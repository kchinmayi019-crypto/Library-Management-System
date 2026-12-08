const readline = require("node:readline/promises");
const bcrypt = require("bcryptjs");
const db = require("./database/connection");

async function createAdmin() {
    const prompts = readline.createInterface({
        input: process.stdin,
        output: process.stdout
    });
    let password = "";

    try {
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
        prompts.close();
        password = "";
        db.close();
    }
}

createAdmin().catch((error) => {
    console.error(`Admin setup failed: ${error.message}`);
    process.exitCode = 1;
});
