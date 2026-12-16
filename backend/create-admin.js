const readline = require("node:readline/promises");
const path = require("node:path");
const bcrypt = require("bcryptjs");
require("dotenv").config({ path: path.join(__dirname, ".env") });
const { getDatabasePath } = require("./database/databasePath");
const { acquireDatabaseLock } = require("./database/maintenanceLock");

async function createAdmin() {
    const lock = acquireDatabaseLock(getDatabasePath(), "admin-setup");
    let db;
    let prompts;
    let password = "";

    try {
        const { openDatabase } = require("./database/connection");
        db = openDatabase(lock);
        const initializeDatabase = require("./database/init");
        await initializeDatabase(lock);

        prompts = readline.createInterface({
            input: process.stdin,
            output: process.stdout
        });

        const name = (await prompts.question("Admin name: ")).trim();
        const email = (await prompts.question("Admin email: ")).trim();

        if (!name || !email) {
            throw new Error("Name and email are required.");
        }

        const existingAdmin = db
            .prepare("SELECT 1 FROM admins WHERE email = ? COLLATE NOCASE")
            .get(email);
        if (existingAdmin) {
            throw new Error("An admin with that email already exists.");
        }

        password = await prompts.question("Admin password: ");
        if (!password) {
            throw new Error("Password is required.");
        }

        const passwordHash = await bcrypt.hash(password, 12);
        password = "";

        try {
            db.prepare(
                "INSERT INTO admins (name, email, password) VALUES (?, ?, ?)"
            ).run(name, email, passwordHash);
        } catch (error) {
            if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
                throw new Error("An admin with that email already exists.");
            }
            throw error;
        }

        console.log("Admin account created successfully.");
    } finally {
        if (prompts) {
            prompts.close();
        }
        password = "";
        try {
            if (db && db.open) {
                db.close();
            }
        } finally {
            lock.release();
        }
    }
}

createAdmin().catch((error) => {
    console.error(`Admin setup failed: ${error.message}`);
    process.exitCode = 1;
});
