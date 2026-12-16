const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { after, before } = require("node:test");
const jwt = require("jsonwebtoken");

function createTestContext() {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "library-test-"));
    const jwtSecret = crypto.randomBytes(32).toString("hex");
    process.env.LIBRARY_DB_PATH = path.join(tempDir, "library.test.db");
    process.env.LIBRARY_BACKUP_DIR = path.join(tempDir, "backups");
    process.env.JWT_SECRET = jwtSecret;

    const { acquireDatabaseLock } = require("../database/maintenanceLock");
    const lock = acquireDatabaseLock(process.env.LIBRARY_DB_PATH, "test-context");
    const { openDatabase } = require("../database/connection");
    const db = openDatabase(lock);
    const initializeDatabase = require("../database/init");

    const { loadServerConfig } = require("../config/serverConfig");
    const createApp = require("../app");
    const app = createApp(
        loadServerConfig({
            NODE_ENV: "test",
            CORS_ORIGINS: "http://127.0.0.1:5501",
            TRUST_PROXY_HOPS: "0"
        })
    );

    let server;
    let baseUrl;
    before(async () => {
        await initializeDatabase(lock);
        server = app.listen(0, "127.0.0.1");
        await new Promise((resolve, reject) => {
            server.once("listening", resolve);
            server.once("error", reject);
        });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    after(async () => {
        if (server) {
            await new Promise((resolve, reject) => {
                server.close((error) => (error ? reject(error) : resolve()));
            });
        }
        db.close();
        lock.release();
        fs.rmSync(tempDir, { recursive: true, force: true });
    });

    async function request(method, route, options = {}) {
        const headers = { ...options.headers };
        const token = options.token === undefined ? signToken() : options.token;
        if (token) {
            headers.Authorization = `Bearer ${token}`;
        }
        if (options.idempotencyKey !== undefined) {
            headers["Idempotency-Key"] = options.idempotencyKey;
        }
        if (options.body !== undefined) {
            headers["Content-Type"] = "application/json";
        }

        const response = await fetch(`${baseUrl}${route}`, {
            method,
            headers,
            ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {})
        });

        const responseText = await response.text();
        const body = responseText ? JSON.parse(responseText) : null;
        return { status: response.status, headers: response.headers, body };
    }

    function signToken(subject = "1", options = {}) {
        const payload = {};
        if (subject !== undefined) {
            payload.sub = String(subject);
        }
        return jwt.sign(payload, jwtSecret, {
            algorithm: "HS256",
            expiresIn: "1h",
            ...options
        });
    }

    function dateOffset(days) {
        const modifier = `${days >= 0 ? "+" : ""}${days} days`;
        return db.prepare("SELECT date('now', ?) AS value").get(modifier).value;
    }

    function resetDatabase() {
        db.transaction(() => {
            db.exec(`
                DELETE FROM fine_payments;
                DELETE FROM fines;
                DELETE FROM book_requests;
                DELETE FROM book_issues;
                DELETE FROM books;
                DELETE FROM students;
                DELETE FROM admins;
            `);
        })();
    }

    return {
        db,
        request,
        signToken,
        dateOffset,
        resetDatabase
    };
}

module.exports = { createTestContext };
