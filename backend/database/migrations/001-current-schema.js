function applyCurrentSchema(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS admins (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            email TEXT NOT NULL UNIQUE,
            password TEXT NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS books (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            isbn TEXT NOT NULL COLLATE NOCASE UNIQUE,
            title TEXT NOT NULL,
            author TEXT NOT NULL,
            category TEXT NOT NULL,
            publisher TEXT NOT NULL DEFAULT '',
            total_copies INTEGER NOT NULL CHECK (total_copies >= 0),
            available_copies INTEGER NOT NULL CHECK (
                available_copies >= 0 AND available_copies <= total_copies
            ),
            date_added DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS students (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            usn TEXT NOT NULL COLLATE NOCASE UNIQUE,
            name TEXT NOT NULL,
            email TEXT NOT NULL,
            phone TEXT NOT NULL,
            department TEXT NOT NULL,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS book_issues (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            student_id INTEGER NOT NULL,
            book_id INTEGER NOT NULL,
            issue_date TEXT NOT NULL,
            due_date TEXT NOT NULL,
            return_date TEXT,
            status TEXT NOT NULL DEFAULT 'issued'
                CHECK (status IN ('issued', 'returned')),
            FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE RESTRICT,
            FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE RESTRICT,
            CHECK (
                (status = 'issued' AND return_date IS NULL) OR
                (status = 'returned' AND return_date IS NOT NULL)
            )
        );

        CREATE INDEX IF NOT EXISTS idx_book_issues_student_id
            ON book_issues(student_id);
        CREATE INDEX IF NOT EXISTS idx_book_issues_book_id
            ON book_issues(book_id);
        CREATE INDEX IF NOT EXISTS idx_book_issues_status_due_date
            ON book_issues(status, due_date);
        CREATE INDEX IF NOT EXISTS idx_book_issues_issue_date
            ON book_issues(issue_date);
        CREATE INDEX IF NOT EXISTS idx_book_issues_status_return_date
            ON book_issues(status, return_date);

        CREATE TABLE IF NOT EXISTS fines (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            issue_id INTEGER NOT NULL UNIQUE,
            overdue_days INTEGER NOT NULL CHECK (overdue_days > 0),
            daily_rate_paise INTEGER NOT NULL CHECK (daily_rate_paise > 0),
            total_amount_paise INTEGER NOT NULL CHECK (total_amount_paise > 0),
            amount_paid_paise INTEGER NOT NULL DEFAULT 0 CHECK (
                amount_paid_paise >= 0 AND amount_paid_paise <= total_amount_paise
            ),
            payment_status TEXT NOT NULL DEFAULT 'Pending'
                CHECK (payment_status IN ('Pending', 'Paid')),
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (issue_id) REFERENCES book_issues(id) ON DELETE RESTRICT,
            CHECK (
                (amount_paid_paise = total_amount_paise AND payment_status = 'Paid') OR
                (amount_paid_paise < total_amount_paise AND payment_status = 'Pending')
            )
        );

        CREATE TABLE IF NOT EXISTS fine_payments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            fine_id INTEGER NOT NULL,
            amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
            paid_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            idempotency_key TEXT,
            response_json TEXT,
            FOREIGN KEY (fine_id) REFERENCES fines(id) ON DELETE RESTRICT
        );

        CREATE INDEX IF NOT EXISTS idx_fine_payments_fine_id
            ON fine_payments(fine_id);
        CREATE INDEX IF NOT EXISTS idx_fines_payment_status
            ON fines(payment_status);
    `);

    const finePaymentColumns = new Set(
        db.pragma("table_info(fine_payments)").map((column) => column.name)
    );
    if (!finePaymentColumns.has("idempotency_key")) {
        db.exec("ALTER TABLE fine_payments ADD COLUMN idempotency_key TEXT");
    }
    if (!finePaymentColumns.has("response_json")) {
        db.exec("ALTER TABLE fine_payments ADD COLUMN response_json TEXT");
    }

    db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_fine_payments_idempotency_key
            ON fine_payments(idempotency_key)
            WHERE idempotency_key IS NOT NULL;
    `);

    installInventoryTriggers(db);
}

function installInventoryTriggers(db) {
    const triggerNames = [
        "books_inventory_insert_guard",
        "books_inventory_update_guard",
        "book_issues_insert_availability_guard",
        "book_issues_insert_availability_update",
        "book_issues_return_availability_guard",
        "book_issues_return_availability_update",
        "book_issues_reopen_guard"
    ];
    const installedTriggers = db
        .prepare(
            `SELECT name
             FROM sqlite_master
             WHERE type = 'trigger' AND name IN (${triggerNames.map(() => "?").join(", ")})`
        )
        .all(...triggerNames);

    if (installedTriggers.length === triggerNames.length) {
        return;
    }

    const inventoryMismatches = db
        .prepare(
            `SELECT
                book.id,
                book.total_copies,
                book.available_copies,
                COUNT(issue.id) AS issued_count
             FROM books AS book
             LEFT JOIN book_issues AS issue
                ON issue.book_id = book.id AND issue.status = 'issued'
             GROUP BY book.id
             HAVING book.available_copies <> book.total_copies - COUNT(issue.id)
                 OR COUNT(issue.id) > book.total_copies
             ORDER BY book.id`
        )
        .all();

    if (inventoryMismatches.length > 0) {
        const bookIds = inventoryMismatches.map((book) => book.id).join(", ");
        throw new Error(
            `Cannot install inventory guards because inventory is inconsistent for book IDs: ${bookIds}.`
        );
    }

    db.exec(`
        CREATE TRIGGER IF NOT EXISTS books_inventory_insert_guard
        BEFORE INSERT ON books
        WHEN NEW.available_copies <> NEW.total_copies
        BEGIN
            SELECT RAISE(ABORT, 'New books must start with all copies available.');
        END;

        CREATE TRIGGER IF NOT EXISTS books_inventory_update_guard
        BEFORE UPDATE OF total_copies, available_copies ON books
        WHEN NEW.total_copies < (
                SELECT COUNT(*)
                FROM book_issues
                WHERE book_id = OLD.id AND status = 'issued'
            )
            OR (
                NEW.available_copies >= 0
                AND NEW.available_copies <= NEW.total_copies
                AND NEW.available_copies <> NEW.total_copies - (
                    SELECT COUNT(*)
                    FROM book_issues
                    WHERE book_id = OLD.id AND status = 'issued'
                )
            )
        BEGIN
            SELECT RAISE(ABORT, 'Book inventory must match its active issue records.');
        END;

        CREATE TRIGGER IF NOT EXISTS book_issues_insert_availability_guard
        BEFORE INSERT ON book_issues
        WHEN NEW.status = 'issued'
            AND COALESCE(
                (SELECT available_copies FROM books WHERE id = NEW.book_id),
                0
            ) < 1
        BEGIN
            SELECT RAISE(ABORT, 'No copies are available to issue.');
        END;

        CREATE TRIGGER IF NOT EXISTS book_issues_insert_availability_update
        AFTER INSERT ON book_issues
        WHEN NEW.status = 'issued'
        BEGIN
            UPDATE books
            SET available_copies = available_copies - 1
            WHERE id = NEW.book_id;
        END;

        CREATE TRIGGER IF NOT EXISTS book_issues_return_availability_guard
        BEFORE UPDATE OF status ON book_issues
        WHEN OLD.status = 'issued'
            AND NEW.status = 'returned'
            AND (
                SELECT available_copies >= total_copies
                FROM books
                WHERE id = OLD.book_id
            )
        BEGIN
            SELECT RAISE(ABORT, 'Book availability is already at its total copy count.');
        END;

        CREATE TRIGGER IF NOT EXISTS book_issues_return_availability_update
        AFTER UPDATE OF status ON book_issues
        WHEN OLD.status = 'issued' AND NEW.status = 'returned'
        BEGIN
            UPDATE books
            SET available_copies = available_copies + 1
            WHERE id = NEW.book_id;
        END;

        CREATE TRIGGER IF NOT EXISTS book_issues_reopen_guard
        BEFORE UPDATE OF status ON book_issues
        WHEN OLD.status = 'returned' AND NEW.status = 'issued'
        BEGIN
            SELECT RAISE(ABORT, 'Returned issue records cannot be reopened.');
        END;
    `);
}

module.exports = {
    version: 1,
    name: "adopt-current-library-schema",
    up: applyCurrentSchema
};
