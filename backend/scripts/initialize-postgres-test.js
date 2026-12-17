
const path = require("node:path");

require("dotenv").config({
    path: path.join(__dirname, "..", ".env")
});

if (!process.env.TEST_DATABASE_URL) {
    throw new Error("TEST_DATABASE_URL is missing from backend/.env.");
}

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;

const {
    initializePostgresDatabase
} = require("../database/postgresInit");

const {
    closePool
} = require("../database/postgres");

async function main() {
    try {
        await initializePostgresDatabase();
        console.log("PostgreSQL test database initialized successfully.");
    } finally {
        await closePool();
    }
}

main().catch((error) => {
    console.error("PostgreSQL test initialization failed:", error.message);
    process.exitCode = 1;
});
