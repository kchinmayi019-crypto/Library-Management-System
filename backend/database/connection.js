
const Database = require("better-sqlite3");
const fs = require("node:fs");
const { getDatabasePath } = require("./databasePath");
const { assertDatabaseLock } = require("./maintenanceLock");

let database;
let databaseHandle;
let databaseLock;

function createGuardedHandle(target, lock, dbPath, type) {
    let proxy;
    proxy = new Proxy(target, {
        get(currentTarget, property) {
            const value = Reflect.get(currentTarget, property, currentTarget);
            if (typeof value !== "function") {
                return value;
            }

            return (...args) => {
                if (!(type === "database" && property === "close")) {
                    if (!database || !database.open) {
                        throw new Error("The database connection is closed.");
                    }
                    assertDatabaseLock(lock, dbPath);
                }

                const result = Reflect.apply(value, currentTarget, args);
                if (result === currentTarget) {
                    return proxy;
                }
                if (type === "database" && property === "prepare") {
                    return createGuardedHandle(result, lock, dbPath, "statement");
                }
                if (type === "database" && property === "transaction") {
                    return createGuardedTransaction(result, lock, dbPath);
                }
                if (type === "statement" && property === "iterate") {
                    return createGuardedHandle(result, lock, dbPath, "iterator");
                }
                return result;
            };
        }
    });
    return proxy;
}

function createGuardedTransaction(transaction, lock, dbPath) {
    const assertAccess = () => {
        if (!database || !database.open) {
            throw new Error("The database connection is closed.");
        }
        assertDatabaseLock(lock, dbPath);
    };
    const guardedTransaction = (...args) => {
        assertAccess();
        return Reflect.apply(transaction, transaction, args);
    };

    for (const mode of ["default", "deferred", "immediate", "exclusive"]) {
        if (typeof transaction[mode] === "function") {
            Object.defineProperty(guardedTransaction, mode, {
                value: (...args) => {
                    assertAccess();
                    return Reflect.apply(transaction[mode], transaction, args);
                }
            });
        }
    }

    return guardedTransaction;
}

function openDatabase(lock) {
    const dbPath = getDatabasePath();
    assertDatabaseLock(lock, dbPath);
    if (database && database.open) {
        throw new Error("The database is already open in this process.");
    }

    const databaseFileExisted = dbPath !== ":memory:" && fs.existsSync(dbPath);
    const openedDatabase = new Database(dbPath);
    try {
        openedDatabase.pragma("foreign_keys = ON");
        Object.defineProperties(openedDatabase, {
            databasePath: { value: dbPath },
            databaseFileExisted: { value: databaseFileExisted }
        });
        database = openedDatabase;
        databaseHandle = createGuardedHandle(openedDatabase, lock, dbPath, "database");
        databaseLock = lock;
        console.log("Connected to SQLite database successfully!");
        return databaseHandle;
    } catch (error) {
        try {
            openedDatabase.close();
        } catch (closeError) {
            throw new AggregateError(
                [error, closeError],
                "Database initialization failed and the connection could not be closed."
            );
        }
        throw error;
    }
}

function getDatabase() {
    if (!database || !database.open) {
        throw new Error("The database is not open; acquire its maintenance lock before opening it.");
    }
    assertDatabaseLock(databaseLock, database.databasePath);
    return databaseHandle;
}

module.exports = { getDatabase, openDatabase };
