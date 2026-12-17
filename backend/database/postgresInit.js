
const { withTransaction } = require("./postgres");
const { createPostgresSchema } = require("./postgresSchema");
const { createPostgresTriggers } = require("./postgresTriggers");

const CURRENT_POSTGRES_SCHEMA_VERSION = 2;

async function migratePostgresSchema(client) {
    await client.query("SELECT pg_advisory_xact_lock(1279873841, 1)");

    await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
    `);

    const versionResult = await client.query(
        "SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations"
    );
    let version = Number(versionResult.rows[0].version);
    if (version > CURRENT_POSTGRES_SCHEMA_VERSION) {
        throw new Error(
            `PostgreSQL schema version ${version} is newer than this application supports (${CURRENT_POSTGRES_SCHEMA_VERSION}).`
        );
    }

    if (version < 1) {
        await createPostgresSchema(client);
        await client.query("INSERT INTO schema_migrations (version) VALUES ($1)", [1]);
        version = 1;
    }

    if (version < 2) {
        await createPostgresSchema(client);
        await client.query(`
            ALTER TABLE book_issues
                ALTER COLUMN issue_date TYPE DATE USING issue_date::date,
                ALTER COLUMN issue_date SET DEFAULT CURRENT_DATE,
                ALTER COLUMN due_date TYPE DATE USING due_date::date,
                ALTER COLUMN return_date TYPE DATE USING return_date::date
        `);
        await createPostgresTriggers(client);
        await client.query("INSERT INTO schema_migrations (version) VALUES ($1)", [2]);
    } else {
        await createPostgresTriggers(client);
    }
}

async function initializePostgresDatabase() {
    await withTransaction(async (client) => {
        await migratePostgresSchema(client);
    });
}

module.exports = {
    CURRENT_POSTGRES_SCHEMA_VERSION,
    initializePostgresDatabase,
    migratePostgresSchema
};
