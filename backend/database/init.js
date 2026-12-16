const { getDatabase } = require("./connection");
const { migrateDatabase } = require("./migrate");

function initializeDatabase(lock) {
    return migrateDatabase(getDatabase(), lock);
}

module.exports = initializeDatabase;
