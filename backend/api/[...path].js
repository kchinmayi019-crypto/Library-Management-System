
const path = require("node:path");

require("dotenv").config({
    path: path.join(__dirname, "..", ".env")
});

const { loadServerConfig } = require("../config/serverConfig");
const { initializePostgresDatabase } = require("../database/postgresInit");
const createApp = require("../app");

if (!process.env.JWT_SECRET) {
    throw new Error("JWT_SECRET must be configured.");
}

const config = loadServerConfig();

const appPromise = initializePostgresDatabase().then(() => {
    return createApp(config);
});

module.exports = async function handler(req, res) {
    try {
        const app = await appPromise;
        return app(req, res);
    } catch (error) {
        console.error("Backend initialization failed:", error.message);

        return res.status(500).json({
            message: "Backend initialization failed."
        });
    }
};
