const path = require("path");
require("dotenv").config({ path: path.join(__dirname, ".env") });

const { loadServerConfig } = require("./config/serverConfig");
const { getDatabasePath } = require("./database/databasePath");
const { acquireDatabaseLock } = require("./database/maintenanceLock");

async function startServer() {
    const config = loadServerConfig();
    if (!process.env.JWT_SECRET) {
        throw new Error("JWT_SECRET must be set in backend/.env.");
    }

    const databasePath = getDatabasePath();
    const lock = acquireDatabaseLock(databasePath, "server");
    let database;

    try {
        const { openDatabase } = require("./database/connection");
        database = openDatabase(lock);
        const initializeDatabase = require("./database/init");
        await initializeDatabase(lock);

        const createApp = require("./app");
        const app = createApp(config);
        const server = app.listen(config.port);
        await new Promise((resolve, reject) => {
            server.once("listening", resolve);
            server.once("error", reject);
        });

        let cleanedUp = false;
        const cleanup = () => {
            if (cleanedUp) {
                return;
            }
            cleanedUp = true;
            process.removeListener("SIGINT", shutdown);
            process.removeListener("SIGTERM", shutdown);
            try {
                if (database.open) {
                    database.close();
                }
            } finally {
                lock.release();
            }
        };
        const shutdown = () => server.close();

        server.once("close", cleanup);
        process.once("SIGINT", shutdown);
        process.once("SIGTERM", shutdown);
        console.log(`Server is running on port ${config.port}.`);
        return server;
    } catch (error) {
        try {
            if (database && database.open) {
                database.close();
            }
        } finally {
            lock.release();
        }
        throw error;
    }
}

if (require.main === module) {
    startServer().catch((error) => {
        console.error(`Server configuration error: ${error.message}`);
        process.exitCode = 1;
    });
}

module.exports = { startServer };
