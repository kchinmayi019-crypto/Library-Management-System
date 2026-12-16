const path = require("node:path");

function getDatabasePath(env = process.env) {
    const configuredPath = env.LIBRARY_DB_PATH;
    if (configuredPath === ":memory:") {
        return configuredPath;
    }

    return configuredPath
        ? path.resolve(configuredPath)
        : path.join(__dirname, "library.db");
}

module.exports = { getDatabasePath };
