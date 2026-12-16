const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

test("existing payment tables migrate without losing history and gain a unique key index", (t) => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "library-payment-migration-"));
    t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

    const databasePath = path.join(tempDir, "legacy.test.db");
    const backendPath = path.resolve(__dirname, "..");
    const childScript = `
        async function main() {
            const Database = require("better-sqlite3");
            const database = new Database(process.env.LIBRARY_DB_PATH);
            database.pragma("foreign_keys = ON");
            require(${JSON.stringify(
                path.join(backendPath, "database", "migrations", "001-current-schema.js")
            )}).up(database);
            const studentId = database
                .prepare("INSERT INTO students (usn, name, email, phone, department) VALUES (?, ?, ?, ?, ?)")
                .run("PAYMIG01", "Migration Student", "payment-migration@example.test", "1234567890", "Testing")
                .lastInsertRowid;
            const bookId = database
                .prepare("INSERT INTO books (isbn, title, author, category, publisher, total_copies, available_copies) VALUES (?, ?, ?, ?, ?, ?, ?)")
                .run("PAYMIG-ISBN", "Migration Book", "Test Author", "Testing", "Test Publisher", 1, 1)
                .lastInsertRowid;
            const issueId = database
                .prepare("INSERT INTO book_issues (student_id, book_id, issue_date, due_date, return_date, status) VALUES (?, ?, ?, ?, ?, 'returned')")
                .run(studentId, bookId, "2024-01-01", "2024-01-15", "2024-01-20")
                .lastInsertRowid;
            const fineId = database
                .prepare("INSERT INTO fines (issue_id, overdue_days, daily_rate_paise, total_amount_paise, amount_paid_paise, payment_status) VALUES (?, ?, ?, ?, ?, 'Pending')")
                .run(issueId, 5, 500, 2500, 250)
                .lastInsertRowid;
            database
                .prepare("INSERT INTO fine_payments (fine_id, amount_paise) VALUES (?, ?)")
                .run(fineId, 250);
            database.pragma("foreign_keys = OFF");
            database.exec(\`
                DROP INDEX idx_fine_payments_idempotency_key;
                DROP INDEX idx_fine_payments_fine_id;
                ALTER TABLE fine_payments RENAME TO fine_payments_current;
                CREATE TABLE fine_payments (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    fine_id INTEGER NOT NULL,
                    amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
                    paid_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    FOREIGN KEY (fine_id) REFERENCES fines(id) ON DELETE RESTRICT
                );
                INSERT INTO fine_payments (id, fine_id, amount_paise, paid_at)
                    SELECT id, fine_id, amount_paise, paid_at FROM fine_payments_current;
                DROP TABLE fine_payments_current;
                CREATE INDEX idx_fine_payments_fine_id ON fine_payments(fine_id);
                PRAGMA user_version = 0;
            \`);
            database.close();

            const { acquireDatabaseLock } = require(${JSON.stringify(
                path.join(backendPath, "database", "maintenanceLock.js")
            )});
            const lock = acquireDatabaseLock(process.env.LIBRARY_DB_PATH, "test-payment-migration");
            let migrated;
            try {
                const { openDatabase } = require(${JSON.stringify(
                    path.join(backendPath, "database", "connection.js")
                )});
                migrated = openDatabase(lock);
                await require(${JSON.stringify(path.join(backendPath, "database", "init.js"))})(lock);
                const payment = migrated.prepare("SELECT * FROM fine_payments WHERE id = 1").get();
                if (payment.fine_id !== 1 || payment.amount_paise !== 250) {
                    throw new Error("Legacy payment data was not preserved.");
                }
                if (payment.idempotency_key !== null || payment.response_json !== null) {
                    throw new Error("Legacy payment rows should remain valid without request keys.");
                }
                const index = migrated.pragma("index_list(fine_payments)").find(
                    (entry) => entry.name === "idx_fine_payments_idempotency_key"
                );
                if (!index || index.unique !== 1) {
                    throw new Error("The idempotency key index is not unique.");
                }
            } finally {
                try {
                    if (migrated && migrated.open) {
                        migrated.close();
                    }
                } finally {
                    lock.release();
                }
            }
        }

        main().catch((error) => {
            console.error(error);
            process.exitCode = 1;
        });
    `;

    execFileSync(process.execPath, ["-e", childScript], {
        cwd: backendPath,
        env: {
            ...process.env,
            LIBRARY_DB_PATH: databasePath,
            LIBRARY_BACKUP_DIR: path.join(tempDir, "backups"),
            JWT_SECRET: "isolated-payment-migration-test-secret"
        },
        stdio: "pipe"
    });
});
