
const triggerSql = `
CREATE OR REPLACE FUNCTION guard_book_inventory_insert()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.available_copies <> NEW.total_copies THEN
        RAISE EXCEPTION 'New books must start with all copies available.'
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;


CREATE OR REPLACE FUNCTION check_book_inventory()
RETURNS TRIGGER AS $$
DECLARE
    issued_count INTEGER;
BEGIN
    SELECT COUNT(*)::INTEGER
    INTO issued_count
    FROM book_issues
    WHERE book_id = NEW.id
      AND status = 'issued';

    IF NEW.total_copies < issued_count
       OR NEW.available_copies <> NEW.total_copies - issued_count THEN
        RAISE EXCEPTION 'Book inventory must match its active issue records.'
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;


CREATE OR REPLACE FUNCTION guard_book_issue_insert()
RETURNS TRIGGER AS $$
DECLARE
    available_count INTEGER;
BEGIN
    SELECT available_copies
    INTO available_count
    FROM books
    WHERE id = NEW.book_id;

    IF COALESCE(available_count, 0) < 1 THEN
        RAISE EXCEPTION 'No copies are available to issue.'
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;


CREATE OR REPLACE FUNCTION handle_book_issue_insert()
RETURNS TRIGGER AS $$
BEGIN
    UPDATE books
    SET available_copies = available_copies - 1
    WHERE id = NEW.book_id
      AND available_copies > 0;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'No available copies of this book.'
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;


CREATE OR REPLACE FUNCTION guard_book_issue_return()
RETURNS TRIGGER AS $$
DECLARE
    current_available INTEGER;
    total_count INTEGER;
BEGIN
    IF OLD.status = 'issued' AND NEW.status = 'returned' THEN
        SELECT available_copies, total_copies
        INTO current_available, total_count
        FROM books
        WHERE id = OLD.book_id;

        IF current_available >= total_count THEN
            RAISE EXCEPTION 'Book availability is already at its total copy count.'
                USING ERRCODE = '23514';
        END IF;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;


CREATE OR REPLACE FUNCTION handle_book_issue_return()
RETURNS TRIGGER AS $$
BEGIN
    IF OLD.status = 'issued' AND NEW.status = 'returned' THEN
        UPDATE books
        SET available_copies = available_copies + 1
        WHERE id = OLD.book_id
          AND available_copies < total_copies;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Book inventory cannot be increased.';
        END IF;

    ELSIF OLD.status = 'returned' AND NEW.status = 'issued' THEN
        UPDATE books
        SET available_copies = available_copies - 1
        WHERE id = NEW.book_id
          AND available_copies > 0;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'No available copies of this book.';
        END IF;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;


CREATE OR REPLACE FUNCTION guard_book_issue_reopen()
RETURNS TRIGGER AS $$
BEGIN
    IF OLD.status = 'returned' AND NEW.status = 'issued' THEN
        RAISE EXCEPTION 'Returned issue records cannot be reopened.'
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;


DROP TRIGGER IF EXISTS books_inventory_insert_guard ON books;
CREATE TRIGGER books_inventory_insert_guard
BEFORE INSERT ON books
FOR EACH ROW
EXECUTE FUNCTION guard_book_inventory_insert();


DROP TRIGGER IF EXISTS books_inventory_update_guard ON books;
CREATE TRIGGER books_inventory_update_guard
BEFORE UPDATE OF total_copies, available_copies ON books
FOR EACH ROW
EXECUTE FUNCTION check_book_inventory();


DROP TRIGGER IF EXISTS book_issues_insert_availability_guard ON book_issues;
CREATE TRIGGER book_issues_insert_availability_guard
BEFORE INSERT ON book_issues
FOR EACH ROW
WHEN (NEW.status = 'issued')
EXECUTE FUNCTION guard_book_issue_insert();


DROP TRIGGER IF EXISTS book_issues_insert_availability_update ON book_issues;
CREATE TRIGGER book_issues_insert_availability_update
AFTER INSERT ON book_issues
FOR EACH ROW
WHEN (NEW.status = 'issued')
EXECUTE FUNCTION handle_book_issue_insert();


DROP TRIGGER IF EXISTS book_issues_return_availability_guard ON book_issues;
CREATE TRIGGER book_issues_return_availability_guard
BEFORE UPDATE OF status ON book_issues
FOR EACH ROW
WHEN (OLD.status = 'issued' AND NEW.status = 'returned')
EXECUTE FUNCTION guard_book_issue_return();


DROP TRIGGER IF EXISTS book_issues_return_availability_update ON book_issues;
CREATE TRIGGER book_issues_return_availability_update
AFTER UPDATE OF status ON book_issues
FOR EACH ROW
WHEN (OLD.status IS DISTINCT FROM NEW.status)
EXECUTE FUNCTION handle_book_issue_return();


DROP TRIGGER IF EXISTS book_issues_reopen_guard ON book_issues;
CREATE TRIGGER book_issues_reopen_guard
BEFORE UPDATE OF status ON book_issues
FOR EACH ROW
WHEN (OLD.status = 'returned' AND NEW.status = 'issued')
EXECUTE FUNCTION guard_book_issue_reopen();
`;

async function createPostgresTriggers(client) {
    await client.query(triggerSql);
}

module.exports = { createPostgresTriggers };
