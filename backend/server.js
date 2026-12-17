
const path = require("path");

require("dotenv").config({
    path: path.join(__dirname, ".env")
});

const { loadServerConfig } = require("./config/serverConfig");
const { initializePostgresDatabase } = require("./database/postgresInit");
const { closePool } = require("./database/postgres");
const createApp = require("./app");

async function startServer() {
    const config = loadServerConfig();

    if (!process.env.JWT_SECRET) {
        throw new Error("JWT_SECRET must be set in backend/.env.");
    }

    if (!process.env.DATABASE_URL) {
        throw new Error("DATABASE_URL must be set in backend/.env.");
    }

    await initializePostgresDatabase();

    const app = createApp(config);
    const server = app.listen(config.port);

    await new Promise((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
    });

    console.log(`PostgreSQL backend is running on port ${config.port}.`);

    let shuttingDown = false;

    async function shutdown() {
        if (shuttingDown) {
            return;
        }

        shuttingDown = true;

        server.close(async () => {
            try {
                await closePool();
                console.log("PostgreSQL connection pool closed.");
                process.exit(0);
            } catch (error) {
                console.error("Shutdown error:", error.message);
                process.exit(1);
            }
        });
    }

    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);

    return server;
}

if (require.main === module) {
    startServer().catch(async (error) => {
        console.error(`Server startup failed: ${error.message}`);

        try {
            await closePool();
        } catch {
            // Preserve the original startup error.
        }

        process.exitCode = 1;
    });
}

module.exports = { startServer };
