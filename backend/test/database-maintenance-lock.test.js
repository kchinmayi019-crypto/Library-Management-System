const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { after, before, test } = require("node:test");
const { CURRENT_SCHEMA_VERSION } = require("../database/schemaVersion");

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "library-maintenance-lock-"));
const databasePath = path.join(tempDir, "library.test.db");
const backupDirectory = path.join(tempDir, "backups");
process.env.LIBRARY_DB_PATH = databasePath;
process.env.LIBRARY_BACKUP_DIR = backupDirectory;
process.env.JWT_SECRET = "maintenance-lock-test-secret";
process.env.NODE_ENV = "test";
process.env.TRUST_PROXY_HOPS = "0";

const backendDirectory = path.resolve(__dirname, "..");
const restoreScript = path.join(backendDirectory, "scripts", "restore-database.js");
const serverScript = `
    const { startServer } = require(${JSON.stringify(path.join(backendDirectory, "server.js"))});
    process.on("message", (message) => {
        if (message === "shutdown") {
            process.emit("SIGTERM");
        } else if (message === "inspect") {
            const database = require(${JSON.stringify(
                path.join(backendDirectory, "database", "connection.js")
            )}).getDatabase();
            process.send({
                type: "inspection",
                adminCount: database
                    .prepare("SELECT COUNT(*) AS count FROM admins WHERE email = ?")
                    .get("lock-test@example.test").count,
                userVersion: database.pragma("user_version", { simple: true })
            });
        }
    });
    startServer()
        .then(() => console.log("SERVER_READY"))
        .catch((error) => {
            console.error(error.message);
            process.exitCode = 1;
        });
`;

let lock;
let database;
let backupPath;
let serverProcess;

before(async () => {
    const { acquireDatabaseLock } = require("../database/maintenanceLock");
    lock = acquireDatabaseLock(databasePath, "test-lock");
    const { openDatabase } = require("../database/connection");
    database = openDatabase(lock);
    const initializeDatabase = require("../database/init");
    const { createDatabaseBackup } = require("../database/maintenance");

    await initializeDatabase(lock);
    database
        .prepare("INSERT INTO admins (name, email, password) VALUES (?, ?, ?)")
        .run("Lock Test Admin", "lock-test@example.test", "test-hash");
    backupPath = await createDatabaseBackup(
        database,
        backupDirectory,
        "known-good.db",
        lock
    );
    database.close();
    lock.release();
});

after(async () => {
    if (serverProcess && serverProcess.exitCode === null) {
        serverProcess.send("shutdown", () => serverProcess.disconnect());
        await waitForExit(serverProcess);
    }
    if (database && database.open) {
        database.close();
    }
    if (lock) {
        lock.release();
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
});

function waitForExit(child) {
    if (child.exitCode !== null) {
        return Promise.resolve(child.exitCode);
    }
    return new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", (code) => resolve(code));
    });
}

async function getAvailablePort() {
    const listener = net.createServer();
    await new Promise((resolve, reject) => {
        listener.once("error", reject);
        listener.listen(0, "127.0.0.1", resolve);
    });
    const { port } = listener.address();
    await new Promise((resolve, reject) => {
        listener.close((error) => (error ? reject(error) : resolve()));
    });
    return port;
}

function startServerChild(port) {
    return spawn(process.execPath, ["-e", serverScript], {
        cwd: backendDirectory,
        env: {
            ...process.env,
            LIBRARY_DB_PATH: databasePath,
            LIBRARY_BACKUP_DIR: backupDirectory,
            JWT_SECRET: "maintenance-lock-test-secret",
            NODE_ENV: "test",
            PORT: String(port),
            TRUST_PROXY_HOPS: "0"
        },
        stdio: ["ignore", "pipe", "pipe", "ipc"]
    });
}

function waitForReady(child) {
    return new Promise((resolve, reject) => {
        let output = "";
        const timer = setTimeout(() => {
            reject(new Error(`Server did not start in time. Output: ${output}`));
        }, 10000);

        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", (chunk) => {
            output += chunk;
            if (output.includes("SERVER_READY")) {
                clearTimeout(timer);
                resolve();
            }
        });
        child.stderr.on("data", (chunk) => {
            output += chunk;
        });
        child.once("error", (error) => {
            clearTimeout(timer);
            reject(error);
        });
        child.once("exit", (code) => {
            clearTimeout(timer);
            reject(new Error(`Server exited before readiness (${code}). Output: ${output}`));
        });
    });
}

function inspectServerDatabase(child) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            child.removeListener("message", onMessage);
            reject(new Error("Server did not return its database inspection."));
        }, 5000);
        const onMessage = (message) => {
            if (message && message.type === "inspection") {
                clearTimeout(timer);
                child.removeListener("message", onMessage);
                resolve(message);
            }
        };
        child.on("message", onMessage);
        child.send("inspect");
    });
}

test("active server blocks restore and startup; graceful shutdown releases the lock", async () => {
    const lockPath = `${databasePath}.maintenance.lock`;
    const port = await getAvailablePort();
    serverProcess = startServerChild(port);
    await waitForReady(serverProcess);
    assert.ok(fs.existsSync(lockPath));

    const secondServer = spawnSync(
        process.execPath,
        [
            "-e",
            `require(${JSON.stringify(path.join(backendDirectory, "server.js"))}).startServer().catch((error) => { console.error(error.message); process.exitCode = 1; });`
        ],
        {
            cwd: backendDirectory,
            encoding: "utf8",
            env: {
                ...process.env,
                LIBRARY_DB_PATH: databasePath,
                LIBRARY_BACKUP_DIR: backupDirectory,
                JWT_SECRET: "maintenance-lock-test-secret",
                NODE_ENV: "test",
                PORT: String(port),
                TRUST_PROXY_HOPS: "0"
            }
        }
    );
    assert.notEqual(secondServer.status, 0);
    assert.match(`${secondServer.stdout}${secondServer.stderr}`, /Database is locked/);

    const restoreWhileActive = spawnSync(
        process.execPath,
        [restoreScript, backupPath, "--confirm"],
        {
            cwd: backendDirectory,
            encoding: "utf8",
            env: {
                ...process.env,
                LIBRARY_DB_PATH: databasePath,
                LIBRARY_BACKUP_DIR: backupDirectory,
                JWT_SECRET: "maintenance-lock-test-secret"
            }
        }
    );
    assert.notEqual(restoreWhileActive.status, 0);
    assert.match(`${restoreWhileActive.stdout}${restoreWhileActive.stderr}`, /Database is locked/);

    const maintenanceScripts = [
        path.join(backendDirectory, "scripts", "backup-database.js"),
        path.join(backendDirectory, "scripts", "migrate-database.js"),
        path.join(backendDirectory, "create-admin.js")
    ];
    for (const script of maintenanceScripts) {
        const blockedCommand = spawnSync(process.execPath, [script], {
            cwd: backendDirectory,
            encoding: "utf8",
            env: {
                ...process.env,
                LIBRARY_DB_PATH: databasePath,
                LIBRARY_BACKUP_DIR: backupDirectory,
                JWT_SECRET: "maintenance-lock-test-secret"
            }
        });
        assert.notEqual(blockedCommand.status, 0, `${path.basename(script)} should be blocked`);
        assert.match(`${blockedCommand.stdout}${blockedCommand.stderr}`, /Database is locked/);
    }

    const databaseState = await inspectServerDatabase(serverProcess);
    assert.equal(databaseState.adminCount, 1);
    assert.equal(databaseState.userVersion, CURRENT_SCHEMA_VERSION);
    assert.deepEqual(
        fs.readdirSync(backupDirectory).filter((name) => name.includes("pre-restore")),
        []
    );

    serverProcess.send("shutdown", () => serverProcess.disconnect());
    assert.equal(await waitForExit(serverProcess), 0);
    assert.equal(fs.existsSync(lockPath), false);

    const restoreAfterShutdown = spawnSync(
        process.execPath,
        [restoreScript, backupPath, "--confirm"],
        {
            cwd: backendDirectory,
            encoding: "utf8",
            env: {
                ...process.env,
                LIBRARY_DB_PATH: databasePath,
                LIBRARY_BACKUP_DIR: backupDirectory,
                JWT_SECRET: "maintenance-lock-test-secret"
            }
        }
    );
    assert.equal(restoreAfterShutdown.status, 0, restoreAfterShutdown.stderr);
    assert.match(restoreAfterShutdown.stdout, /Pre-restore safety backup/);

    const invalidDatabasePath = path.join(tempDir, "database-is-a-directory");
    fs.mkdirSync(invalidDatabasePath);
    const failedStartupLockPath = `${invalidDatabasePath}.maintenance.lock`;
    const failedStartup = spawnSync(
        process.execPath,
        [
            "-e",
            `require(${JSON.stringify(path.join(backendDirectory, "server.js"))}).startServer().catch((error) => { console.error(error.message); process.exitCode = 1; });`
        ],
        {
            cwd: backendDirectory,
            encoding: "utf8",
            env: {
                ...process.env,
                LIBRARY_DB_PATH: invalidDatabasePath,
                LIBRARY_BACKUP_DIR: backupDirectory,
                JWT_SECRET: "maintenance-lock-test-secret",
                NODE_ENV: "test",
                PORT: String(await getAvailablePort()),
                TRUST_PROXY_HOPS: "0"
            }
        }
    );
    assert.notEqual(failedStartup.status, 0);
    assert.match(
        `${failedStartup.stdout}${failedStartup.stderr}`,
        /unable to open database file|SQLITE_CANTOPEN/i
    );
    assert.equal(fs.existsSync(failedStartupLockPath), false);
});
