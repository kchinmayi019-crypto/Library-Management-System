const fs = require("node:fs");
const path = require("node:path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });
const { getDatabasePath } = require("../database/databasePath");
const { acquireDatabaseLock } = require("../database/maintenanceLock");
const { getBackupDirectory, restoreDatabase } = require("../database/maintenance");

function parseArguments(args) {
    const confirmed = args.includes("--confirm");
    const backupPath = args.find((argument) => !argument.startsWith("--"));
    if (!backupPath || !confirmed) {
        throw new Error(
            "Usage: npm run db:restore -- <backup-file> --confirm (stop the server first)."
        );
    }
    return { backupPath: path.resolve(backupPath), confirmed };
}

async function main() {
    const { backupPath, confirmed } = parseArguments(process.argv.slice(2));
    const databasePath = getDatabasePath();
    if (
        databasePath === ":memory:" ||
        !fs.existsSync(databasePath) ||
        !fs.existsSync(backupPath)
    ) {
        throw new Error("Both the live database and requested backup must already exist.");
    }

    const lock = acquireDatabaseLock(databasePath, "database-restore");
    let database;
    try {
        const { openDatabase } = require("../database/connection");
        database = openDatabase(lock);
        const result = await restoreDatabase({
            database,
            databasePath,
            backupPath,
            backupDirectory: getBackupDirectory(),
            confirmed,
            lock
        });
        console.log(`Database restored successfully: ${result.databasePath}`);
        console.log(`Pre-restore safety backup: ${result.safetyBackupPath}`);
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
        console.error(`Database restore failed: ${error.message}`);
        process.exitCode = 1;
    });
}

module.exports = { main };
