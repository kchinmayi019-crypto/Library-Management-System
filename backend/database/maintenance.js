const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Database = require("better-sqlite3");
const { CURRENT_SCHEMA_VERSION } = require("./schemaVersion");
const { validateSchemaContract } = require("./schemaContract");
const { assertDatabaseLock } = require("./maintenanceLock");
const { getDatabasePath } = require("./databasePath");

const PROJECT_ROOT = path.resolve(__dirname, "..", "..");

function isWithinDirectory(candidatePath, directoryPath) {
    const relativePath = path.relative(directoryPath, candidatePath);
    return (
        relativePath === "" ||
        (!relativePath.startsWith(`..${path.sep}`) &&
            relativePath !== ".." &&
            !path.isAbsolute(relativePath))
    );
}

function assertOutsideProject(candidatePath, description) {
    const resolvedPath = path.resolve(candidatePath);
    if (isWithinDirectory(resolvedPath, PROJECT_ROOT)) {
        throw new Error(`${description} must be outside the project repository.`);
    }
    return resolvedPath;
}

function getBackupDirectory(value = process.env.LIBRARY_BACKUP_DIR) {
    const requestedPath = value
        ? path.resolve(value)
        : path.join(os.homedir(), ".library-management-system", "backups");
    assertOutsideProject(requestedPath, "Backup directory");
    fs.mkdirSync(requestedPath, { recursive: true });

    const backupDirectory = fs.realpathSync(requestedPath);
    assertOutsideProject(backupDirectory, "Backup directory");
    return backupDirectory;
}

function makeBackupFileName(label) {
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    return `library-${label}-${timestamp}-${crypto.randomUUID()}.db`;
}

function validateLibrarySchema(
    database,
    userVersion = database.pragma("user_version", { simple: true }),
    options
) {
    validateSchemaContract(database, userVersion, options);
}

function validateDatabaseFile(databasePath, options = {}) {
    const resolvedPath = path.resolve(databasePath);
    if (!fs.existsSync(resolvedPath) || !fs.statSync(resolvedPath).isFile()) {
        throw new Error("Database file does not exist or is not a regular file.");
    }

    const configuredDatabasePath = getDatabasePath();
    if (
        configuredDatabasePath !== ":memory:" &&
        fs.existsSync(configuredDatabasePath) &&
        fs.realpathSync(configuredDatabasePath) === fs.realpathSync(resolvedPath)
    ) {
        assertDatabaseLock(options.lock, configuredDatabasePath);
    }

    const database = new Database(resolvedPath, {
        readonly: true,
        fileMustExist: true
    });

    try {
        const integrityResult = database.pragma("integrity_check", { simple: true });
        if (integrityResult !== "ok") {
            throw new Error(`SQLite integrity check failed: ${String(integrityResult)}`);
        }

        const foreignKeyViolations = database.pragma("foreign_key_check");
        if (foreignKeyViolations.length > 0) {
            throw new Error(
                `SQLite foreign-key check found ${foreignKeyViolations.length} violation(s).`
            );
        }

        const userVersion = database.pragma("user_version", { simple: true });
        if (
            options.maximumUserVersion !== undefined &&
            userVersion > options.maximumUserVersion
        ) {
            throw new Error("Database was created by a newer application version.");
        }

        if (options.requireLibrarySchema) {
            validateLibrarySchema(database, userVersion, {
                requireCanonicalTableDefinitions: true
            });
        }

        return { userVersion };
    } finally {
        database.close();
    }
}

async function createDatabaseBackup(database, backupDirectory, fileName, lock) {
    assertDatabaseLock(lock, database.databasePath);
    const resolvedBackupDirectory = getBackupDirectory(backupDirectory);
    if (path.basename(fileName) !== fileName || !/^[A-Za-z0-9._-]+\.db$/.test(fileName)) {
        throw new Error("Backup file name must be a simple .db file name.");
    }

    const destinationPath = path.join(resolvedBackupDirectory, fileName);
    if (fs.existsSync(destinationPath)) {
        throw new Error("Backup destination already exists; refusing to overwrite it.");
    }

    const temporaryPath = path.join(
        resolvedBackupDirectory,
        `.${fileName}.${crypto.randomUUID()}.tmp`
    );
    try {
        await database.backup(temporaryPath);
        validateDatabaseFile(temporaryPath);
        fs.renameSync(temporaryPath, destinationPath);
        return destinationPath;
    } catch (error) {
        if (fs.existsSync(temporaryPath)) {
            fs.unlinkSync(temporaryPath);
        }
        throw error;
    }
}

function removeFileIfPresent(filePath) {
    if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
    }
}

async function restoreDatabase({
    database,
    databasePath,
    backupPath,
    backupDirectory,
    confirmed,
    lock
}) {
    assertDatabaseLock(lock, databasePath);
    if (confirmed !== true) {
        throw new Error("Restore requires explicit confirmation.");
    }

    const requestedDatabasePath = path.resolve(databasePath);
    if (
        !fs.existsSync(requestedDatabasePath) ||
        !fs.statSync(requestedDatabasePath).isFile()
    ) {
        throw new Error("The live database must already exist; restore will not create it.");
    }

    const resolvedDatabasePath = fs.realpathSync(requestedDatabasePath);
    const requestedBackupPath = path.resolve(backupPath);
    const resolvedBackupPath = assertOutsideProject(
        fs.realpathSync(requestedBackupPath),
        "Restore source"
    );
    if (resolvedDatabasePath === resolvedBackupPath) {
        throw new Error("Restore source and live database paths must be different.");
    }
    validateDatabaseFile(resolvedBackupPath, {
        requireLibrarySchema: true,
        maximumUserVersion: CURRENT_SCHEMA_VERSION
    });
    const resolvedBackupDirectory = getBackupDirectory(backupDirectory);

    const temporaryRestorePath = path.join(
        path.dirname(resolvedDatabasePath),
        `.${path.basename(resolvedDatabasePath)}.restore-${crypto.randomUUID()}.tmp`
    );
    const displacedDatabasePath = path.join(
        path.dirname(resolvedDatabasePath),
        `.${path.basename(resolvedDatabasePath)}.previous-${crypto.randomUUID()}.tmp`
    );

    let sourceDatabase;
    let oldDatabaseMoved = false;
    let restoredDatabaseInstalled = false;

    try {
        sourceDatabase = new Database(resolvedBackupPath, {
            readonly: true,
            fileMustExist: true
        });
        await sourceDatabase.backup(temporaryRestorePath);
        sourceDatabase.close();
        sourceDatabase = null;

        validateDatabaseFile(temporaryRestorePath, {
            requireLibrarySchema: true,
            maximumUserVersion: CURRENT_SCHEMA_VERSION
        });

        assertDatabaseLock(lock, databasePath);
        const safetyBackupPath = await createDatabaseBackup(
            database,
            resolvedBackupDirectory,
            makeBackupFileName("pre-restore"),
            lock
        );

        assertDatabaseLock(lock, databasePath);
        const journalMode = database.pragma("journal_mode", { simple: true });
        if (journalMode === "wal") {
            const checkpoint = database.pragma("wal_checkpoint(TRUNCATE)")[0];
            if (checkpoint.busy !== 0) {
                throw new Error("Could not checkpoint the live database before restore.");
            }
        }
        database.close();

        assertDatabaseLock(lock, databasePath);
        removeFileIfPresent(`${resolvedDatabasePath}-wal`);
        removeFileIfPresent(`${resolvedDatabasePath}-shm`);
        fs.renameSync(resolvedDatabasePath, displacedDatabasePath);
        oldDatabaseMoved = true;
        fs.renameSync(temporaryRestorePath, resolvedDatabasePath);
        restoredDatabaseInstalled = true;

        validateDatabaseFile(resolvedDatabasePath, {
            requireLibrarySchema: true,
            maximumUserVersion: CURRENT_SCHEMA_VERSION,
            lock
        });

        fs.unlinkSync(displacedDatabasePath);
        oldDatabaseMoved = false;
        return { databasePath: resolvedDatabasePath, safetyBackupPath };
    } catch (error) {
        if (sourceDatabase) {
            sourceDatabase.close();
        }
        if (restoredDatabaseInstalled && fs.existsSync(resolvedDatabasePath)) {
            fs.unlinkSync(resolvedDatabasePath);
        }
        if (oldDatabaseMoved && fs.existsSync(displacedDatabasePath)) {
            fs.renameSync(displacedDatabasePath, resolvedDatabasePath);
        }
        throw error;
    } finally {
        removeFileIfPresent(temporaryRestorePath);
    }
}

module.exports = {
    assertOutsideProject,
    createDatabaseBackup,
    getBackupDirectory,
    makeBackupFileName,
    restoreDatabase,
    validateLibrarySchema,
    validateDatabaseFile
};
