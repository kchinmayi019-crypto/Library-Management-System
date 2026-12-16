const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { after, before, test } = require("node:test");
const Database = require("better-sqlite3");
const currentSchemaMigration = require("../database/migrations/001-current-schema");
const { CURRENT_SCHEMA_VERSION } = require("../database/schemaVersion");

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "library-maintenance-"));
const databasePath = path.join(tempDir, "library.test.db");
const backupDirectory = path.join(tempDir, "backups");
process.env.LIBRARY_DB_PATH = databasePath;
process.env.LIBRARY_BACKUP_DIR = backupDirectory;
process.env.JWT_SECRET = "database-maintenance-tests-use-an-isolated-secret";

let database;
let initializeDatabase;
let maintenance;
let lock;

before(async () => {
    const { acquireDatabaseLock } = require("../database/maintenanceLock");
    lock = acquireDatabaseLock(databasePath, "test-maintenance");
    const { openDatabase } = require("../database/connection");
    database = openDatabase(lock);
    initializeDatabase = require("../database/init");
    maintenance = require("../database/maintenance");
    await initializeDatabase(lock);
});

after(() => {
    if (database.open) {
        database.close();
    }
    lock.release();
    fs.rmSync(tempDir, { recursive: true, force: true });
});

function insertAdmin(email, name) {
    return database
        .prepare("INSERT INTO admins (name, email, password) VALUES (?, ?, ?)")
        .run(name, email, "test-password-hash").lastInsertRowid;
}

test("migrations establish a schema version and reruns are no-ops", async () => {
    assert.equal(database.pragma("user_version", { simple: true }), CURRENT_SCHEMA_VERSION);
    assert.deepEqual(await initializeDatabase(lock), {
        currentVersion: CURRENT_SCHEMA_VERSION,
        appliedMigrations: []
    });
});

test("SQLite backup API creates validated, non-overwriting backups outside the repository in WAL mode", async () => {
    assert.equal(database.pragma("journal_mode = WAL", { simple: true }), "wal");
    const adminId = insertAdmin("backup-record@example.test", "Backup Record");
    const repositoryRoot = path.resolve(__dirname, "..", "..");
    assert.throws(() => maintenance.getBackupDirectory(repositoryRoot), /outside the project/);
    assert.throws(
        () => maintenance.validateDatabaseFile(databasePath),
        /active database maintenance lock is required/i
    );
    const wrongPathLock = require("../database/maintenanceLock").acquireDatabaseLock(
        path.join(tempDir, "another.test.db"),
        "test-validation"
    );
    try {
        assert.throws(
            () => maintenance.validateDatabaseFile(databasePath, { lock: wrongPathLock }),
            /required database maintenance lock is not held/i
        );
    } finally {
        wrongPathLock.release();
    }
    assert.equal(
        maintenance.validateDatabaseFile(databasePath, {
            requireLibrarySchema: true,
            maximumUserVersion: CURRENT_SCHEMA_VERSION,
            lock
        }).userVersion,
        CURRENT_SCHEMA_VERSION
    );
    const backupName = "library-snapshot-test.db";
    const backupPath = await maintenance.createDatabaseBackup(
        database,
        backupDirectory,
        backupName,
        lock
    );

    assert.ok(fs.existsSync(backupPath));
    assert.ok(!backupPath.startsWith(`${repositoryRoot}${path.sep}`));
    assert.equal(
        maintenance.validateDatabaseFile(backupPath, {
            requireLibrarySchema: true,
            maximumUserVersion: CURRENT_SCHEMA_VERSION
        }).userVersion,
        CURRENT_SCHEMA_VERSION
    );
    const backup = new Database(backupPath, { readonly: true, fileMustExist: true });
    assert.equal(
        backup.prepare("SELECT name FROM admins WHERE id = ?").get(adminId).name,
        "Backup Record"
    );
    backup.close();

    await assert.rejects(
        maintenance.createDatabaseBackup(database, backupDirectory, backupName, lock),
        /refusing to overwrite/
    );
});

test("restore requires confirmation and a valid library backup, then preserves a safety snapshot", async () => {
    const studentId = database
        .prepare(
            `INSERT INTO students (usn, name, email, phone, department)
             VALUES (?, ?, ?, ?, ?)`
        )
        .run("RESTORE01", "Restore Student", "restore-student@example.test", "1234567890", "Testing")
        .lastInsertRowid;
    const bookId = database
        .prepare(
            `INSERT INTO books
                (isbn, title, author, category, publisher, total_copies, available_copies)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run("RESTORE-ISBN", "Restore Book", "Test Author", "Testing", "Test Publisher", 1, 1)
        .lastInsertRowid;
    const issueId = database
        .prepare(
            `INSERT INTO book_issues
                (student_id, book_id, issue_date, due_date, return_date, status)
             VALUES (?, ?, ?, ?, ?, 'returned')`
        )
        .run(studentId, bookId, "2024-01-01", "2024-01-15", "2024-01-20")
        .lastInsertRowid;
    const fineId = database
        .prepare(
            `INSERT INTO fines
                (issue_id, overdue_days, daily_rate_paise, total_amount_paise, amount_paid_paise, payment_status)
             VALUES (?, ?, ?, ?, ?, 'Pending')`
        )
        .run(issueId, 5, 500, 2500, 1000)
        .lastInsertRowid;
    database
        .prepare(
            `INSERT INTO fine_payments (fine_id, amount_paise, idempotency_key, response_json)
             VALUES (?, ?, ?, ?)`
        )
        .run(fineId, 1000, "restore-payment-key", JSON.stringify({ paymentId: 1 }));

    const snapshotName = "library-restore-source.db";
    const snapshotPath = await maintenance.createDatabaseBackup(
        database,
        backupDirectory,
        snapshotName,
        lock
    );
    insertAdmin("restore-later@example.test", "Added After Backup");

    const stateBeforeRejectedRestore = () => {
        const tables = [
            "admins",
            "students",
            "books",
            "book_issues",
            "fines",
            "fine_payments"
        ];
        return {
            records: Object.fromEntries(
                tables.map((table) => [
                    table,
                    database.prepare(`SELECT * FROM "${table}" ORDER BY id`).all()
                ])
            ),
            userVersion: database.pragma("user_version", { simple: true })
        };
    };
    const originalState = stateBeforeRejectedRestore();
    const safetyBackupCount = () =>
        fs.readdirSync(backupDirectory).filter((name) => name.includes("pre-restore")).length;
    const originalSafetyBackupCount = safetyBackupCount();

    await assert.rejects(
        maintenance.restoreDatabase({
            database,
            databasePath,
            backupPath: snapshotPath,
            backupDirectory,
            confirmed: false,
            lock
        }),
        /explicit confirmation/
    );

    const invalidBackupPath = path.join(tempDir, "not-a-database.db");
    fs.writeFileSync(invalidBackupPath, "not sqlite");
    await assert.rejects(
        maintenance.restoreDatabase({
            database,
            databasePath,
            backupPath: invalidBackupPath,
            backupDirectory,
            confirmed: true,
            lock
        })
    );
    assert.deepEqual(stateBeforeRejectedRestore(), originalState);
    assert.equal(safetyBackupCount(), originalSafetyBackupCount);

    const invalidBackups = [
        {
            name: "incomplete-table.db",
            create(filePath) {
                const incomplete = new Database(filePath);
                incomplete.pragma("user_version = 1");
                incomplete.close();
            },
            error: /missing required library table/
        },
        {
            name: "incomplete-column.db",
            mutate(candidate) {
                candidate.exec("ALTER TABLE fine_payments DROP COLUMN response_json");
            },
            error: /missing required column/
        },
        {
            name: "incompatible-table-constraint.db",
            mutate(candidate) {
                candidate.pragma("foreign_keys = OFF");
                candidate.exec(`
                    DROP TRIGGER books_inventory_insert_guard;
                    DROP TRIGGER books_inventory_update_guard;
                    DROP TRIGGER book_issues_insert_availability_guard;
                    DROP TRIGGER book_issues_insert_availability_update;
                    DROP TRIGGER book_issues_return_availability_guard;
                    DROP TRIGGER book_issues_return_availability_update;
                    DROP TRIGGER book_issues_reopen_guard;
                    CREATE TABLE replacement_books (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        isbn TEXT NOT NULL COLLATE NOCASE UNIQUE,
                        title TEXT NOT NULL,
                        author TEXT NOT NULL,
                        category TEXT NOT NULL,
                        publisher TEXT NOT NULL DEFAULT '',
                        total_copies INTEGER NOT NULL CHECK (total_copies >= 0),
                        available_copies INTEGER NOT NULL,
                        date_added DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                    INSERT INTO replacement_books SELECT * FROM books;
                    DROP TABLE books;
                    ALTER TABLE replacement_books RENAME TO books;
                `);
                currentSchemaMigration.up(candidate);
            },
            error: /incompatible table definition: books/
        },
        {
            name: "incomplete-index.db",
            mutate(candidate) {
                candidate.exec("DROP INDEX idx_fines_payment_status");
            },
            error: /missing required index/
        },
        {
            name: "incomplete-trigger.db",
            mutate(candidate) {
                candidate.exec("DROP TRIGGER books_inventory_insert_guard");
            },
            error: /missing required trigger/
        },
        {
            name: "incompatible-trigger.db",
            mutate(candidate) {
                candidate.exec(`
                    DROP TRIGGER books_inventory_insert_guard;
                    CREATE TRIGGER books_inventory_insert_guard
                    BEFORE INSERT ON books
                    BEGIN
                        SELECT 1;
                    END;
                `);
            },
            error: /incompatible trigger/
        },
        {
            name: "incompatible-version.db",
            mutate(candidate) {
                candidate.pragma("user_version = 99");
            },
            error: /newer application version|not supported for restore/
        }
    ];

    for (const invalidBackup of invalidBackups) {
        const invalidPath = path.join(tempDir, invalidBackup.name);
        if (invalidBackup.create) {
            invalidBackup.create(invalidPath);
        } else {
            fs.copyFileSync(snapshotPath, invalidPath);
            const candidate = new Database(invalidPath);
            try {
                invalidBackup.mutate(candidate);
            } finally {
                candidate.close();
            }
        }

        await assert.rejects(
            maintenance.restoreDatabase({
                database,
                databasePath,
                backupPath: invalidPath,
                backupDirectory,
                confirmed: true,
                lock
            }),
            invalidBackup.error
        );
        assert.deepEqual(stateBeforeRejectedRestore(), originalState);
        assert.equal(safetyBackupCount(), originalSafetyBackupCount);
    }

    assert.equal(database.open, true);

    const result = await maintenance.restoreDatabase({
        database,
        databasePath,
        backupPath: snapshotPath,
        backupDirectory,
        confirmed: true,
        lock
    });
    assert.ok(fs.existsSync(result.safetyBackupPath));
    assert.equal(
        maintenance.validateDatabaseFile(result.safetyBackupPath, {
            requireLibrarySchema: true,
            maximumUserVersion: CURRENT_SCHEMA_VERSION
        }).userVersion,
        CURRENT_SCHEMA_VERSION
    );

    database = require("../database/connection").openDatabase(lock);
    assert.equal(
        database
            .prepare("SELECT COUNT(*) AS count FROM admins WHERE email = ?")
            .get("backup-record@example.test").count,
        1
    );
    assert.equal(
        database
            .prepare("SELECT COUNT(*) AS count FROM admins WHERE email = ?")
            .get("restore-later@example.test").count,
        0
    );
    assert.deepEqual(
        database.prepare("SELECT usn, name FROM students WHERE id = ?").get(studentId),
        { usn: "RESTORE01", name: "Restore Student" }
    );
    assert.deepEqual(
        database.prepare("SELECT isbn, title FROM books WHERE id = ?").get(bookId),
        { isbn: "RESTORE-ISBN", title: "Restore Book" }
    );
    assert.deepEqual(
        database
            .prepare("SELECT student_id, book_id, status FROM book_issues WHERE id = ?")
            .get(issueId),
        { student_id: studentId, book_id: bookId, status: "returned" }
    );
    assert.deepEqual(
        database
            .prepare("SELECT total_amount_paise, amount_paid_paise FROM fines WHERE id = ?")
            .get(fineId),
        { total_amount_paise: 2500, amount_paid_paise: 1000 }
    );
    assert.deepEqual(
        database
            .prepare(
                `SELECT amount_paise, idempotency_key, response_json
                 FROM fine_payments WHERE fine_id = ?`
            )
            .get(fineId),
        {
            amount_paise: 1000,
            idempotency_key: "restore-payment-key",
            response_json: JSON.stringify({ paymentId: 1 })
        }
    );
    assert.equal(database.pragma("user_version", { simple: true }), CURRENT_SCHEMA_VERSION);
    assert.equal(database.pragma("foreign_key_check").length, 0);
});

test("failed legacy migration rolls back schema changes and retains its pre-migration backup", () => {
    const legacyDirectory = path.join(tempDir, "legacy-migration");
    fs.mkdirSync(legacyDirectory);
    const legacyDatabasePath = path.join(legacyDirectory, "legacy.db");
    const legacyBackupDirectory = path.join(legacyDirectory, "backups");
    const legacyDatabase = new Database(legacyDatabasePath);
    legacyDatabase.exec(`
        CREATE TABLE fine_payments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            fine_id INTEGER NOT NULL,
            amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
            paid_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            idempotency_key TEXT,
            response_json TEXT
        );
        INSERT INTO fine_payments (fine_id, amount_paise, idempotency_key)
            VALUES (1, 100, 'duplicate-key');
        INSERT INTO fine_payments (fine_id, amount_paise, idempotency_key)
            VALUES (2, 200, 'duplicate-key');
    `);
    legacyDatabase.close();

    const backendDirectory = path.resolve(__dirname, "..");
    const childScript = `
        async function main() {
            const { acquireDatabaseLock } = require(${JSON.stringify(
                path.join(backendDirectory, "database", "maintenanceLock.js")
            )});
            const lock = acquireDatabaseLock(process.env.LIBRARY_DB_PATH, "test-migration");
            const { openDatabase } = require(${JSON.stringify(
                path.join(backendDirectory, "database", "connection.js")
            )});
            const database = openDatabase(lock);
            const initializeDatabase = require(${JSON.stringify(
                path.join(backendDirectory, "database", "init.js")
            )});
            let migrationError;
            try {
                await initializeDatabase(lock);
            } catch (error) {
                migrationError = error;
            }
            if (!migrationError || !/UNIQUE constraint failed/.test(migrationError.message)) {
                throw new Error("The intentionally invalid legacy migration did not fail as expected.");
            }

            if (database.pragma("user_version", { simple: true }) !== 0) {
                throw new Error("Failed migration advanced the database version.");
            }
            const tables = database
                .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name <> 'sqlite_sequence'")
                .all()
                .map((row) => row.name);
            if (tables.length !== 1 || tables[0] !== "fine_payments") {
                throw new Error("Failed migration did not roll back its schema changes.");
            }
            database.close();
            lock.release();
        }

        main().catch((error) => {
            console.error(error);
            process.exitCode = 1;
        });
    `;

    execFileSync(process.execPath, ["-e", childScript], {
        cwd: backendDirectory,
        env: {
            ...process.env,
            LIBRARY_DB_PATH: legacyDatabasePath,
            LIBRARY_BACKUP_DIR: legacyBackupDirectory,
            JWT_SECRET: "isolated-legacy-migration-test-secret"
        },
        stdio: "pipe"
    });

    const backups = fs.readdirSync(legacyBackupDirectory).filter((name) => name.endsWith(".db"));
    assert.equal(backups.length, 1);
    assert.equal(
        maintenance.validateDatabaseFile(path.join(legacyBackupDirectory, backups[0]))
            .userVersion,
        0
    );
});
