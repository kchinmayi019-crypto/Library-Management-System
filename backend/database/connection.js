
const Database = require("better-sqlite3");
const path = require("path");

// Create the database file path
const dbPath = process.env.LIBRARY_DB_PATH || path.join(__dirname, "library.db");

// Connect to the database
const db = new Database(dbPath);

// Enable foreign key support
db.pragma("foreign_keys = ON");

console.log("Connected to SQLite database successfully!");

module.exports = db;
