const { CURRENT_SCHEMA_VERSION } = require("./schemaVersion");
const {
    createDatabaseBackup,
    getBackupDirectory,
    makeBackupFileName,
    validateLibrarySchema
} = require("./maintenance");
const { assertDatabaseLock } = require("./maintenanceLock");

const migrations = [
    require("./migrations/001-current-schema"),
    require("./migrations/002-fix-books-inventory-trigger"),
    require("./migrations/003-student-auth"),
    require("./migrations/004-book-requests")
];

function validateMigrationList() {
    let expectedVersion = 1;
    for (const migration of migrations) {
        if (migration.version !== expectedVersion) {
            throw new Error(
                `Database migrations must be contiguous; expected version ${expectedVersion}.`
            );
        }
        expectedVersion += 1;
    }

    if (expectedVersion - 1 !== CURRENT_SCHEMA_VERSION) {
        throw new Error("CURRENT_SCHEMA_VERSION does not match the available migrations.");
    }
}

async function migrateDatabase(database, lock) {
    assertDatabaseLock(lock, database.databasePath);
    validateMigrationList();
    const currentVersion = database.pragma("user_version", { simple: true });

    if (!Number.isInteger(currentVersion) || currentVersion < 0) {
        throw new Error("Database has an invalid schema version.");
    }
    if (currentVersion > CURRENT_SCHEMA_VERSION) {
        throw new Error(
            `Database schema version ${currentVersion} is newer than this application supports (${CURRENT_SCHEMA_VERSION}).`
        );
    }

    const pendingMigrations = migrations.filter(
        (migration) => migration.version > currentVersion
    );
    if (pendingMigrations.length === 0) {
        validateLibrarySchema(database, currentVersion);
        return { currentVersion, appliedMigrations: [] };
    }

    if (database.databaseFileExisted && database.databasePath !== ":memory:") {
        const backupDirectory = getBackupDirectory();
        await createDatabaseBackup(
            database,
            backupDirectory,
            makeBackupFileName(
                `pre-migration-v${currentVersion}-to-v${CURRENT_SCHEMA_VERSION}`
            ),
            lock
        );
    }

    const appliedMigrations = [];
    for (const migration of pendingMigrations) {
        database
            .transaction(() => {
                migration.up(database);
                validateLibrarySchema(database, migration.version);
                database.pragma(`user_version = ${migration.version}`);
            })
            .immediate();
        appliedMigrations.push(migration.name);
    }

    return {
        currentVersion: database.pragma("user_version", { simple: true }),
        appliedMigrations
    };
}

module.exports = { migrateDatabase };
