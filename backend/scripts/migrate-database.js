const path = require("node:path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });
const { getDatabasePath } = require("../database/databasePath");
const { acquireDatabaseLock } = require("../database/maintenanceLock");

async function main() {
    const lock = acquireDatabaseLock(getDatabasePath(), "database-migrate");
    let database;
    try {
        const { openDatabase } = require("../database/connection");
        database = openDatabase(lock);
        const initializeDatabase = require("../database/init");
        const result = await initializeDatabase(lock);
        if (result.appliedMigrations.length === 0) {
            console.log(`Database schema is current at version ${result.currentVersion}.`);
        } else {
            console.log(
                `Applied ${result.appliedMigrations.join(", ")}; schema is now version ${result.currentVersion}.`
            );
        }
    } finally {
        try {
            if (database && database.open) {
                database.close();
            }
        } finally {
            lock.release();
        }
    }
}

if (require.main === module) {
    main().catch((error) => {
        console.error(`Database migration failed: ${error.message}`);
        process.exitCode = 1;
    });
}

module.exports = { main };
