const path = require("path");
require("dotenv").config({ path: path.join(__dirname, ".env") });

const { loadServerConfig } = require("./config/serverConfig");
const createApp = require("./app");

function startServer() {
    const config = loadServerConfig();
    if (!process.env.JWT_SECRET) {
        throw new Error("JWT_SECRET must be set in backend/.env.");
    }

    require("./database/init");
    const app = createApp(config);
    const server = app.listen(config.port, () => {
        console.log(`Server is running on port ${config.port}.`);
    });
    return server;
}

if (require.main === module) {
    try {
        startServer();
    } catch (error) {
        console.error(`Server configuration error: ${error.message}`);
        process.exitCode = 1;
    }
}

module.exports = { startServer };
