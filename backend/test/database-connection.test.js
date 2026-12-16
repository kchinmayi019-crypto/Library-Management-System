const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { after, test } = require("node:test");

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "library-connection-"));
const databasePath = path.join(tempDir, "library.test.db");
process.env.LIBRARY_DB_PATH = databasePath;

const { acquireDatabaseLock } = require("../database/maintenanceLock");
const { getDatabase, openDatabase } = require("../database/connection");

let lock;
let database;

after(() => {
    if (database && database.open) {
        database.close();
    }
    if (lock) {
        lock.release();
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
});

test("database factory requires the current process to own the matching lock", () => {
    assert.throws(() => getDatabase(), /database is not open/i);
    assert.throws(() => openDatabase(), /active database maintenance lock is required/i);
    assert.equal(fs.existsSync(databasePath), false);

    const wrongPathLock = acquireDatabaseLock(
        path.join(tempDir, "another.test.db"),
        "test-connection"
    );
    try {
        assert.throws(
            () => openDatabase(wrongPathLock),
            /required database maintenance lock is not held/i
        );
        assert.equal(fs.existsSync(databasePath), false);
    } finally {
        wrongPathLock.release();
    }

    const forgedLock = { assertHeld() {} };
    assert.throws(() => openDatabase(forgedLock), /active database maintenance lock is required/i);
    assert.equal(fs.existsSync(databasePath), false);

    lock = acquireDatabaseLock(databasePath, "test-connection");
    assert.throws(
        () => acquireDatabaseLock(databasePath, "test-conflict"),
        /Database is locked/
    );

    database = openDatabase(lock);
    assert.equal(database.databasePath, databasePath);
    assert.equal(database.pragma("foreign_keys", { simple: true }), 1);
    assert.equal(getDatabase(), database);
    assert.throws(() => openDatabase(lock), /already open in this process/i);

    const transactionModes = ["default", "deferred", "immediate", "exclusive"];
    const cachedStatement = database.prepare("SELECT 1 AS value");
    const cachedIterator = database.prepare("SELECT 1 AS value").iterate();
    const cachedTransaction = database.transaction(() => {});
    const ownerPath = path.join(lock.lockPath, "owner.json");
    const originalMetadata = JSON.parse(fs.readFileSync(ownerPath, "utf8"));
    fs.writeFileSync(
        ownerPath,
        JSON.stringify({ ...originalMetadata, token: "replacement-owner-token" }),
        "utf8"
    );
    assert.throws(
        () => cachedStatement.get(),
        /database maintenance lock was lost/i
    );
    assert.throws(
        () => cachedIterator.next(),
        /database maintenance lock was lost/i
    );
    assert.throws(
        () => cachedTransaction(),
        /database maintenance lock was lost/i
    );
    for (const mode of transactionModes) {
        if (typeof cachedTransaction[mode] === "function") {
            assert.throws(
                () => cachedTransaction[mode](),
                /database maintenance lock was lost/i
            );
        }
    }
    assert.throws(
        () => lock.release(),
        /ownership changed; refusing to remove the lock/i
    );
    assert.equal(fs.existsSync(lock.lockPath), true);
    fs.writeFileSync(ownerPath, JSON.stringify(originalMetadata), "utf8");
    lock.assertHeld(databasePath);
    assert.equal(cachedStatement.get().value, 1);
    cachedIterator.return();

    database.close();
    assert.throws(() => getDatabase(), /database is not open/i);
    assert.throws(
        () => cachedStatement.get(),
        /database connection is closed/i
    );
    assert.throws(
        () => cachedIterator.next(),
        /database connection is closed/i
    );
    assert.throws(
        () => cachedTransaction(),
        /database connection is closed/i
    );
    for (const mode of transactionModes) {
        if (typeof cachedTransaction[mode] === "function") {
            assert.throws(
                () => cachedTransaction[mode](),
                /database connection is closed/i
            );
        }
    }

    database = openDatabase(lock);
    const replacementStatement = database.prepare("SELECT 1 AS value");
    const replacementTransaction = database.transaction(() => {});

    const oldLock = lock;
    fs.rmSync(oldLock.lockPath, { recursive: true, force: true });
    const replacementLock = acquireDatabaseLock(databasePath, "test-replacement");
    assert.throws(
        () => replacementStatement.get(),
        /database maintenance lock was lost/i
    );
    assert.throws(
        () => getDatabase(),
        /database maintenance lock was lost/i
    );
    assert.throws(
        () => replacementTransaction(),
        /database maintenance lock was lost/i
    );
    for (const mode of transactionModes) {
        if (typeof replacementTransaction[mode] === "function") {
            assert.throws(
                () => replacementTransaction[mode](),
                /database maintenance lock was lost/i
            );
        }
    }
    assert.throws(
        () => oldLock.release(),
        /ownership changed; refusing to remove the lock/i
    );
    assert.equal(fs.existsSync(replacementLock.lockPath), true);
    replacementLock.assertHeld(databasePath);

    database.close();
    assert.throws(() => getDatabase(), /database is not open/i);
    replacementLock.release();
    lock = null;

    assert.equal(fs.existsSync(`${databasePath}.maintenance.lock`), false);
});
