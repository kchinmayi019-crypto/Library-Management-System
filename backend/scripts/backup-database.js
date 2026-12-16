const fs = require("node:fs");
const path = require("node:path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });
const { getDatabasePath } = require("../database/databasePath");
const { acquireDatabaseLock } = require("../database/maintenanceLock");
const {
    createDatabaseBackup,
    getBackupDirectory,
    makeBackupFileName
} = require("../database/maintenance");

function parseDirectoryArgument(args) {
    const index = args.indexOf("--directory");
    if (index === -1) {
        return undefined;
    }
    if (!args[index + 1] || args[index + 1].startsWith("--")) {
        throw new Error("--directory requires a path.");
    }
    return args[index + 1];
}

async function main() {
    const databasePath = getDatabasePath();
    if (databasePath === ":memory:" || !fs.existsSync(databasePath)) {
        throw new Error("The configured library database does not exist; no backup was created.");
    }

    const backupDirectory = getBackupDirectory(parseDirectoryArgument(process.argv.slice(2)));
    const lock = acquireDatabaseLock(databasePath, "database-backup");
    let database;
    try {
        const { openDatabase } = require("../database/connection");
        database = openDatabase(lock);
        const backupPath = await createDatabaseBackup(
            database,
            backupDirectory,
            makeBackupFileName("manual"),
            lock
        );
        console.log(`Validated database backup created at: ${backupPath}`);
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
        console.error(`Database backup failed: ${error.message}`);
        process.exitCode = 1;
    });
}

module.exports = { main };
