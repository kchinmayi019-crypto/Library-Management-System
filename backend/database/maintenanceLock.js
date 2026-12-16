const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const ownedLocks = new WeakSet();
const OWNER_FILE = "owner.json";

function getCanonicalDatabasePath(databasePath) {
    if (typeof databasePath !== "string" || databasePath === ":memory:") {
        throw new Error("A file-backed database is required for maintenance locking.");
    }

    const resolvedPath = path.resolve(databasePath);
    if (fs.existsSync(resolvedPath)) {
        return fs.realpathSync(resolvedPath);
    }

    const parentPath = path.dirname(resolvedPath);
    if (!fs.existsSync(parentPath)) {
        throw new Error("The database directory must exist before acquiring its maintenance lock.");
    }
    return path.join(fs.realpathSync(parentPath), path.basename(resolvedPath));
}

function readLockMetadata(lockPath) {
    try {
        const stats = fs.statSync(lockPath);
        const metadataPath = stats.isDirectory()
            ? path.join(lockPath, OWNER_FILE)
            : lockPath;
        return JSON.parse(fs.readFileSync(metadataPath, "utf8"));
    } catch (error) {
        if (error.code === "ENOENT" || error.code === "ENOTDIR") {
            return null;
        }
        return null;
    }
}

function acquireDatabaseLock(databasePath, role) {
    if (typeof role !== "string" || !/^[a-z-]{1,32}$/.test(role)) {
        throw new Error("A valid maintenance lock role is required.");
    }

    const canonicalPath = getCanonicalDatabasePath(databasePath);
    const lockPath = `${canonicalPath}.maintenance.lock`;
    const token = crypto.randomUUID();
    const metadata = {
        pid: process.pid,
        role,
        token,
        acquiredAt: new Date().toISOString()
    };
    const stagingPath = `${lockPath}.${token}.tmp`;

    let stagingCreated = false;
    try {
        fs.mkdirSync(stagingPath, { mode: 0o700 });
        stagingCreated = true;
        const ownerPath = path.join(stagingPath, OWNER_FILE);
        const fileDescriptor = fs.openSync(ownerPath, "wx", 0o600);
        try {
            fs.writeFileSync(fileDescriptor, JSON.stringify(metadata), "utf8");
            fs.fsyncSync(fileDescriptor);
        } finally {
            fs.closeSync(fileDescriptor);
        }
        fs.renameSync(stagingPath, lockPath);
        stagingCreated = false;
    } catch (error) {
        if (stagingCreated) {
            fs.rmSync(stagingPath, { recursive: true, force: true });
        }
        if (!["EEXIST", "ENOTEMPTY", "EISDIR", "EPERM"].includes(error.code)) {
            throw error;
        }
        const owner = readLockMetadata(lockPath);
        const ownerDescription = owner
            ? `PID ${owner.pid} (${owner.role || "unknown role"})`
            : "an unknown or stale owner";
        throw new Error(
            `Database is locked by ${ownerDescription}. Verify that process is stopped before manually removing ${lockPath}.`
        );
    }

    let released = false;
    const lock = {
        databasePath: canonicalPath,
        lockPath,
        role,
        token,
        assertHeld(targetDatabasePath = databasePath) {
            if (released || getCanonicalDatabasePath(targetDatabasePath) !== canonicalPath) {
                throw new Error("The required database maintenance lock is not held.");
            }
            const currentOwner = readLockMetadata(lockPath);
            if (
                !currentOwner ||
                currentOwner.pid !== process.pid ||
                currentOwner.role !== role ||
                currentOwner.token !== token
            ) {
                throw new Error("The database maintenance lock was lost.");
            }
        },
        release() {
            if (released) {
                return false;
            }

            const currentOwner = readLockMetadata(lockPath);
            if (
                !currentOwner ||
                currentOwner.pid !== process.pid ||
                currentOwner.role !== role ||
                currentOwner.token !== token
            ) {
                throw new Error("Database lock ownership changed; refusing to remove the lock.");
            }

            const ownerPath = path.join(lockPath, OWNER_FILE);
            const releasingPath = path.join(lockPath, `.releasing-${token}`);
            fs.renameSync(ownerPath, releasingPath);
            const releasingOwner = readLockMetadata(releasingPath);
            if (
                !releasingOwner ||
                releasingOwner.pid !== process.pid ||
                releasingOwner.role !== role ||
                releasingOwner.token !== token
            ) {
                try {
                    fs.linkSync(releasingPath, ownerPath);
                    fs.unlinkSync(releasingPath);
                } catch {
                    released = true;
                    throw new Error(
                        `Database lock ownership changed during release; lock retained at ${lockPath}.`
                    );
                }
                released = true;
                throw new Error("Database lock ownership changed; refusing to remove the lock.");
            }

            fs.unlinkSync(releasingPath);
            try {
                fs.rmdirSync(lockPath);
            } catch (error) {
                released = true;
                throw new Error(
                    `Could not safely remove the owned database lock directory ${lockPath}: ${error.message}`
                );
            }
            released = true;
            return true;
        }
    };
    ownedLocks.add(lock);
    return lock;
}

function assertDatabaseLock(lock, databasePath) {
    if (!lock || !ownedLocks.has(lock)) {
        throw new Error("An active database maintenance lock is required.");
    }
    lock.assertHeld(databasePath);
}

module.exports = { acquireDatabaseLock, assertDatabaseLock };
