
const { Pool } = require("pg");

let pool;

function getPool() {
    const connectionString =
        process.env.NODE_ENV === "test"
            ? process.env.TEST_DATABASE_URL
            : process.env.DATABASE_URL;

    if (!connectionString) {
        throw new Error(
            process.env.NODE_ENV === "test"
                ? "TEST_DATABASE_URL must be set for tests."
                : "DATABASE_URL must be set in backend/.env."
        );
    }

    if (!pool) {
        pool = new Pool({
            connectionString,
            max: 5,
            idleTimeoutMillis: 30000,
            connectionTimeoutMillis: 30000,
            allowExitOnIdle: true
        });

        pool.on("error", (error) => {
            console.error("Unexpected PostgreSQL pool error:", error.message);
        });
    }

    return pool;
}

async function query(text, values = []) {
    return getPool().query(text, values);
}

async function withTransaction(callback) {
    const client = await getPool().connect();

    try {
        await client.query("BEGIN");
        const result = await callback(client);
        await client.query("COMMIT");
        return result;
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

async function closePool() {
    if (pool) {
        const currentPool = pool;
        pool = null;
        await currentPool.end();
    }
}

module.exports = {
    getPool,
    query,
    withTransaction,
    closePool
};
