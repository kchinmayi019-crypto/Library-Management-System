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
        const Database = require("better-sqlite3");
        const database = new Database(process.env.LIBRARY_DB_PATH);
        database.exec(\`
            CREATE TABLE fine_payments (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                fine_id INTEGER NOT NULL,
                amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
                paid_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            INSERT INTO fine_payments (fine_id, amount_paise) VALUES (10, 250);
        \`);
        database.close();

        require(${JSON.stringify(path.join(backendPath, "database", "init.js"))});
        const migrated = require(${JSON.stringify(path.join(backendPath, "database", "connection.js"))});
        const payment = migrated.prepare("SELECT * FROM fine_payments WHERE id = 1").get();
        if (payment.fine_id !== 10 || payment.amount_paise !== 250) {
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
        migrated.close();
    `;

    execFileSync(process.execPath, ["-e", childScript], {
        cwd: backendPath,
        env: {
            ...process.env,
            LIBRARY_DB_PATH: databasePath,
            JWT_SECRET: "isolated-payment-migration-test-secret"
        },
        stdio: "pipe"
    });
});
