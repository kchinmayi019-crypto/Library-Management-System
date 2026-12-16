const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { after, before, test } = require("node:test");
const bcrypt = require("bcryptjs");
const express = require("express");
const jwt = require("jsonwebtoken");

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "library-auth-rate-limit-"));
process.env.LIBRARY_DB_PATH = path.join(tempDir, "library.test.db");
process.env.LIBRARY_BACKUP_DIR = path.join(tempDir, "backups");
process.env.JWT_SECRET = "auth-rate-limit-tests-use-an-isolated-secret";

const { acquireDatabaseLock } = require("../database/maintenanceLock");
const lock = acquireDatabaseLock(process.env.LIBRARY_DB_PATH, "test-auth");
const { openDatabase } = require("../database/connection");
const db = openDatabase(lock);
const initializeDatabase = require("../database/init");

const admin = {
    name: "Rate Limit Test Admin",
    email: "rate-limit@example.test",
    password: "A-Strong-Test-Password"
};
let adminId;

before(async () => {
    await initializeDatabase(lock);
    const passwordHash = await bcrypt.hash(admin.password, 12);
    adminId = db
        .prepare("INSERT INTO admins (name, email, password) VALUES (?, ?, ?)")
        .run(admin.name, admin.email, passwordHash).lastInsertRowid;
});

after(() => {
    db.close();
    lock.release();
    fs.rmSync(tempDir, { recursive: true, force: true });
});

function createAppWithFreshLoginLimiter() {
    const authRoutesPath = require.resolve("../routes/authRoutes");
    delete require.cache[authRoutesPath];

    const app = express();
    app.use(express.json());
    app.use("/api/auth", require("../routes/authRoutes"));
    app.use("/api/books", require("../routes/booksRoutes"));
    return app;
}

async function withServer(callback) {
    const server = createAppWithFreshLoginLimiter().listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
    });

    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    try {
        await callback(baseUrl);
    } finally {
        await new Promise((resolve, reject) => {
            server.close((error) => (error ? reject(error) : resolve()));
        });
    }
}

async function sendRequest(baseUrl, route, { method = "GET", body, token } = {}) {
    const response = await fetch(`${baseUrl}${route}`, {
        method,
        headers: {
            ...(body ? { "Content-Type": "application/json" } : {}),
            ...(token ? { Authorization: `Bearer ${token}` } : {})
        },
        ...(body ? { body: JSON.stringify(body) } : {})
    });

    let responseBody = null;
    try {
        responseBody = await response.json();
    } catch {
        responseBody = null;
    }

    return { status: response.status, headers: response.headers, body: responseBody };
}

test("successful login still returns a JWT and invalid credentials return 401", async () => {
    await withServer(async (baseUrl) => {
        const successfulLogin = await sendRequest(baseUrl, "/api/auth/login", {
            method: "POST",
            body: { email: admin.email, password: admin.password }
        });
        assert.equal(successfulLogin.status, 200);
        assert.equal(typeof successfulLogin.body.token, "string");
        assert.deepEqual(Object.keys(successfulLogin.body.admin).sort(), ["email", "id", "name"]);
        const claims = jwt.verify(successfulLogin.body.token, process.env.JWT_SECRET);
        assert.equal(claims.sub, String(adminId));
        assert.equal(claims.role, "admin");

        const invalidLogin = await sendRequest(baseUrl, "/api/auth/login", {
            method: "POST",
            body: { email: admin.email, password: "incorrect-password" }
        });
        assert.equal(invalidLogin.status, 401);
        assert.equal(invalidLogin.body.message, "Invalid email or password.");
    });
});

test("five failed attempts are allowed, the next is rate limited, and Books remains available", async () => {
    await withServer(async (baseUrl) => {
        for (let attempt = 0; attempt < 5; attempt += 1) {
            const failedLogin = await sendRequest(baseUrl, "/api/auth/login", {
                method: "POST",
                body: { email: admin.email, password: "incorrect-password" }
            });
            assert.equal(failedLogin.status, 401);
        }

        const limitedLogin = await sendRequest(baseUrl, "/api/auth/login", {
            method: "POST",
            body: { email: admin.email, password: "incorrect-password" }
        });
        assert.equal(limitedLogin.status, 429);
        assert.match(limitedLogin.body.message, /Too many login attempts/);
        assert.ok(
            [...limitedLogin.headers.keys()].some((header) =>
                header.toLowerCase().startsWith("ratelimit")
            )
        );
        const limitedStudentLogin = await sendRequest(baseUrl, "/api/auth/student-login", {
            method: "POST",
            body: { usn: "UNKNOWN", password: "incorrect-password" }
        });
        assert.equal(limitedStudentLogin.status, 429);

        const token = jwt.sign({ sub: String(adminId) }, process.env.JWT_SECRET, {
            algorithm: "HS256",
            expiresIn: "1h"
        });
        const booksResponse = await sendRequest(baseUrl, "/api/books", { token });
        assert.equal(booksResponse.status, 200);
        assert.ok(Array.isArray(booksResponse.body.books));
    });
});
