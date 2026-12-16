
function fixBooksInventoryTrigger(db) {
    db.exec(`
        DROP TRIGGER IF EXISTS books_inventory_update_guard;

        CREATE TRIGGER books_inventory_update_guard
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
    `);
}

module.exports = {
    version: 2,
    name: "fix-books-inventory-update-trigger",
    up: fixBooksInventoryTrigger
};
