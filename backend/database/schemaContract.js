const { CURRENT_SCHEMA_VERSION } = require("./schemaVersion");
const Database = require("better-sqlite3");
const currentSchemaMigration = require("./migrations/001-current-schema");
const inventoryTriggerMigration = require("./migrations/002-fix-books-inventory-trigger");
const studentAuthMigration = require("./migrations/003-student-auth");
const bookRequestsMigration = require("./migrations/004-book-requests");

const SCHEMA_MIGRATIONS = [
    currentSchemaMigration,
    inventoryTriggerMigration,
    studentAuthMigration,
    bookRequestsMigration
];

const REQUIRED_COLUMNS = {
    admins: ["id", "name", "email", "password", "created_at"],
    books: [
        "id",
        "isbn",
        "title",
        "author",
        "category",
        "publisher",
        "total_copies",
        "available_copies",
        "date_added"
    ],
    students: ["id", "usn", "name", "email", "phone", "department", "created_at"],
    book_issues: [
        "id",
        "student_id",
        "book_id",
        "issue_date",
        "due_date",
        "return_date",
        "status"
    ],
    fines: [
        "id",
        "issue_id",
        "overdue_days",
        "daily_rate_paise",
        "total_amount_paise",
        "amount_paid_paise",
        "payment_status",
        "created_at",
        "updated_at"
    ],
    fine_payments: ["id", "fine_id", "amount_paise", "paid_at"]
};

const VERSIONED_COLUMNS = [
    { version: 2, table: "fine_payments", columns: ["idempotency_key", "response_json"] },
    { version: 3, table: "students", columns: ["password_hash"] }
];

const VERSIONED_TABLES = [
    {
        version: 4,
        name: "book_requests",
        columns: ["id", "student_id", "book_id", "request_date", "status", "processed_at"]
    }
];

const UNIQUE_INDEXES = [
    { table: "admins", columns: ["email"] },
    { table: "books", columns: ["isbn"] },
    { table: "students", columns: ["usn"] },
    { table: "fines", columns: ["issue_id"] }
];

const REQUIRED_INDEXES = [
    { table: "book_issues", name: "idx_book_issues_student_id", columns: ["student_id"] },
    { table: "book_issues", name: "idx_book_issues_book_id", columns: ["book_id"] },
    {
        table: "book_issues",
        name: "idx_book_issues_status_due_date",
        columns: ["status", "due_date"]
    },
    { table: "book_issues", name: "idx_book_issues_issue_date", columns: ["issue_date"] },
    {
        table: "book_issues",
        name: "idx_book_issues_status_return_date",
        columns: ["status", "return_date"]
    },
    { table: "fine_payments", name: "idx_fine_payments_fine_id", columns: ["fine_id"] },
    { table: "fines", name: "idx_fines_payment_status", columns: ["payment_status"] },
    {
        table: "fine_payments",
        name: "idx_fine_payments_idempotency_key",
        columns: ["idempotency_key"],
        unique: true,
        partial: true
    }
];

const VERSIONED_INDEXES = [
    { version: 4, table: "book_requests", name: "idx_book_requests_student_id", columns: ["student_id"] },
    {
        version: 4,
        table: "book_requests",
        name: "idx_book_requests_status_date",
        columns: ["status", "request_date"]
    },
    {
        version: 4,
        table: "book_requests",
        name: "idx_book_requests_pending_student_book",
        columns: ["student_id", "book_id"],
        unique: true,
        partial: true
    }
];

const REQUIRED_TRIGGERS = [
    "books_inventory_insert_guard",
    "books_inventory_update_guard",
    "book_issues_insert_availability_guard",
    "book_issues_insert_availability_update",
    "book_issues_return_availability_guard",
    "book_issues_return_availability_update",
    "book_issues_reopen_guard"
];

const REQUIRED_FOREIGN_KEYS = [
    { table: "book_issues", column: "student_id", targetTable: "students", targetColumn: "id" },
    { table: "book_issues", column: "book_id", targetTable: "books", targetColumn: "id" },
    { table: "fines", column: "issue_id", targetTable: "book_issues", targetColumn: "id" },
    { table: "fine_payments", column: "fine_id", targetTable: "fines", targetColumn: "id" }
];

const VERSIONED_FOREIGN_KEYS = [
    { version: 4, table: "book_requests", column: "student_id", targetTable: "students", targetColumn: "id" },
    { version: 4, table: "book_requests", column: "book_id", targetTable: "books", targetColumn: "id" }
];

const canonicalObjectsByVersion = new Map();

function quoteIdentifier(identifier) {
    return `"${identifier.replace(/"/g, '""')}"`;
}

function normalizeSql(sql) {
    return sql.replace(/\s+/g, " ").trim().replace(/;$/, "").toLowerCase();
}

function getCanonicalObjects(userVersion) {
    const schemaVersion = userVersion === 0 ? 1 : userVersion;
    if (canonicalObjectsByVersion.has(schemaVersion)) {
        return canonicalObjectsByVersion.get(schemaVersion);
    }

    const database = new Database(":memory:");
    try {
        for (const migration of SCHEMA_MIGRATIONS) {
            if (migration.version <= schemaVersion) {
                migration.up(database);
            }
        }
        const canonicalObjects = new Map(
            database
                .prepare(
                    "SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL"
                )
                .all()
                .map((object) => [`${object.type}:${object.name}`, normalizeSql(object.sql)])
        );
        canonicalObjectsByVersion.set(schemaVersion, canonicalObjects);
        return canonicalObjects;
    } finally {
        database.close();
    }
}

function getIndexDefinitions(database, tableName) {
    return database.pragma(`index_list(${quoteIdentifier(tableName)})`).map((index) => ({
        name: index.name,
        unique: Boolean(index.unique),
        partial: Boolean(index.partial),
        columns: database
            .pragma(`index_info(${quoteIdentifier(index.name)})`)
            .map((column) => column.name)
    }));
}

function hasIndex(indexes, expected) {
    return indexes.some((index) =>
        (!expected.name || index.name === expected.name) &&
        index.unique === Boolean(expected.unique) &&
        index.partial === Boolean(expected.partial) &&
        index.columns.length === expected.columns.length &&
        index.columns.every((column, position) => column === expected.columns[position])
    );
}

function validateColumns(database, userVersion) {
    for (const [tableName, requiredColumns] of Object.entries(REQUIRED_COLUMNS)) {
        const existingColumns = new Set(
            database.pragma(`table_info(${quoteIdentifier(tableName)})`).map((column) => column.name)
        );
        if (existingColumns.size === 0) {
            throw new Error(`Database is missing required library table: ${tableName}.`);
        }

        const columns = [...requiredColumns];
        for (const versionedColumn of VERSIONED_COLUMNS) {
            if (versionedColumn.table === tableName && userVersion >= versionedColumn.version) {
                columns.push(...versionedColumn.columns);
            }
        }
        const missingColumns = columns.filter((column) => !existingColumns.has(column));
        if (missingColumns.length > 0) {
            throw new Error(
                `Database table ${tableName} is missing required column(s): ${missingColumns.join(", ")}.`
            );
        }
    }

    for (const versionedTable of VERSIONED_TABLES) {
        if (userVersion < versionedTable.version) {
            continue;
        }
        const existingColumns = new Set(
            database
                .pragma(`table_info(${quoteIdentifier(versionedTable.name)})`)
                .map((column) => column.name)
        );
        const missingColumns = versionedTable.columns.filter((column) => !existingColumns.has(column));
        if (missingColumns.length > 0) {
            throw new Error(
                `Database table ${versionedTable.name} is missing required column(s): ${missingColumns.join(", ")}.`
            );
        }
    }
}

function validateIndexes(database, userVersion) {
    const versionedTables = VERSIONED_TABLES.filter((table) => userVersion >= table.version);
    const indexesByTable = new Map(
        [
            ...Object.keys(REQUIRED_COLUMNS),
            ...versionedTables.map((table) => table.name)
        ].map((table) => [table, getIndexDefinitions(database, table)])
    );

    for (const expected of UNIQUE_INDEXES) {
        if (!hasIndex(indexesByTable.get(expected.table), { ...expected, unique: true })) {
            throw new Error(
                `Database is missing the required unique index on ${expected.table}(${expected.columns.join(", ")}).`
            );
        }
    }

    if (userVersion < 2) {
        const paymentColumns = new Set(
            database.pragma("table_info(fine_payments)").map((column) => column.name)
        );
        if (paymentColumns.has("idempotency_key")) {
            const duplicateKeys = database
                .prepare(
                    `SELECT idempotency_key
                     FROM fine_payments
                     WHERE idempotency_key IS NOT NULL
                     GROUP BY idempotency_key
                     HAVING COUNT(*) > 1
                     LIMIT 1`
                )
                .get();
            if (duplicateKeys) {
                throw new Error("Database has duplicate fine-payment idempotency keys.");
            }
        }
        return;
    }

    const versionedIndexes = VERSIONED_INDEXES.filter((index) => userVersion >= index.version);
    for (const expected of [...REQUIRED_INDEXES, ...versionedIndexes]) {
        if (!hasIndex(indexesByTable.get(expected.table), expected)) {
            throw new Error(`Database is missing required index: ${expected.name}.`);
        }
    }
}

function validateForeignKeys(database, userVersion) {
    const versionedForeignKeys = VERSIONED_FOREIGN_KEYS.filter(
        (foreignKey) => userVersion >= foreignKey.version
    );
    for (const expected of [...REQUIRED_FOREIGN_KEYS, ...versionedForeignKeys]) {
        const foreignKeys = database.pragma(`foreign_key_list(${quoteIdentifier(expected.table)})`);
        const exists = foreignKeys.some(
            (foreignKey) =>
                foreignKey.from === expected.column &&
                foreignKey.table === expected.targetTable &&
                foreignKey.to === expected.targetColumn &&
                foreignKey.on_delete.toUpperCase() === "RESTRICT"
        );
        if (!exists) {
            throw new Error(
                `Database is missing the required foreign key ${expected.table}.${expected.column}.`
            );
        }
    }
}

function validateTableDefinitions(database, userVersion) {
    if (userVersion === 0) {
        return;
    }

    const canonical = getCanonicalObjects(userVersion);
    const versionedTables = VERSIONED_TABLES.filter((table) => userVersion >= table.version);
    const tableNames = [
        ...Object.keys(REQUIRED_COLUMNS),
        ...versionedTables.map((table) => table.name)
    ];
    for (const tableName of tableNames) {
        const existing = database
            .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?")
            .get(tableName);
        const expectedSql = canonical.get(`table:${tableName}`);
        if (!existing || !expectedSql || normalizeSql(existing.sql) !== expectedSql) {
            throw new Error(`Database has an incompatible table definition: ${tableName}.`);
        }
    }
}

function validateTriggers(database) {
    const triggerRows = database
        .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'")
        .all();
    const existingTriggers = new Set(triggerRows.map((row) => row.name));
    const missingTriggers = REQUIRED_TRIGGERS.filter((name) => !existingTriggers.has(name));
    if (missingTriggers.length > 0) {
        throw new Error(`Database is missing required trigger(s): ${missingTriggers.join(", ")}.`);
    }
}

function validateNamedObjects(database, userVersion) {
    const expectedObjects = [
        ...REQUIRED_INDEXES.map((index) => ({ type: "index", name: index.name })),
        ...VERSIONED_INDEXES.filter((index) => userVersion >= index.version).map((index) => ({
            type: "index",
            name: index.name
        })),
        ...REQUIRED_TRIGGERS.map((name) => ({ type: "trigger", name }))
    ];
    const canonical = getCanonicalObjects(userVersion);

    for (const expected of expectedObjects) {
        const existing = database
            .prepare("SELECT type, sql FROM sqlite_master WHERE name = ?")
            .get(expected.name);
        if (!existing) {
            if (userVersion >= 2) {
                throw new Error(`Database is missing required ${expected.type}: ${expected.name}.`);
            }
            continue;
        }

        const expectedSql = canonical.get(`${expected.type}:${expected.name}`);
        if (
            existing.type !== expected.type ||
            !expectedSql ||
            normalizeSql(existing.sql) !== expectedSql
        ) {
            throw new Error(`Database has an incompatible ${expected.type}: ${expected.name}.`);
        }
    }
}

function validateInventoryConsistency(database) {
    const mismatch = database
        .prepare(
            `SELECT book.id
             FROM books AS book
             LEFT JOIN book_issues AS issue
                ON issue.book_id = book.id AND issue.status = 'issued'
             GROUP BY book.id
             HAVING book.available_copies <> book.total_copies - COUNT(issue.id)
                 OR COUNT(issue.id) > book.total_copies
             LIMIT 1`
        )
        .get();
    if (mismatch) {
        throw new Error(`Database inventory is inconsistent for book ID ${mismatch.id}.`);
    }
}

function validateSchemaContract(database, userVersion, options = {}) {
    if (!Number.isInteger(userVersion) || userVersion < 0 || userVersion > CURRENT_SCHEMA_VERSION) {
        throw new Error(`Database schema version ${userVersion} is not supported for restore.`);
    }
    validateColumns(database, userVersion);
    if (options.requireCanonicalTableDefinitions) {
        validateTableDefinitions(database, userVersion);
    }
    validateIndexes(database, userVersion);
    validateForeignKeys(database, userVersion);
    validateNamedObjects(database, userVersion);
    if (userVersion >= 2) {
        validateTriggers(database);
    }
    validateInventoryConsistency(database);
}

module.exports = { validateSchemaContract };
