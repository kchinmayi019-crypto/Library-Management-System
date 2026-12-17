
const { query, withTransaction } = require("../database/postgres");

const BOOK_COLUMNS =
    "id, isbn, title, author, category, publisher, total_copies, available_copies, date_added";

function validateBookInput(body, defaultAvailableCopies) {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        return { error: "Book details are required." };
    }

    const textFields = [
        ["isbn", 32],
        ["title", 200],
        ["author", 160],
        ["category", 100]
    ];
    const book = {};

    for (const [field, maxLength] of textFields) {
        if (typeof body[field] !== "string") {
            return { error: `${field} is required.` };
        }

        book[field] = body[field].trim();
        if (!book[field] || book[field].length > maxLength) {
            return { error: `${field} must be provided and no longer than ${maxLength} characters.` };
        }
    }

    if (body.publisher !== undefined && typeof body.publisher !== "string") {
        return { error: "publisher must be text." };
    }

    book.publisher = (body.publisher || "").trim();
    if (book.publisher.length > 160) {
        return { error: "publisher must be no longer than 160 characters." };
    }

    book.total_copies = body.total_copies;
    if (!Number.isInteger(book.total_copies) || book.total_copies < 0) {
        return { error: "total_copies must be a non-negative whole number." };
    }

    book.available_copies = defaultAvailableCopies ? book.total_copies : undefined;
    return { book };
}

function parseBookId(value) {
    if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) {
        return null;
    }

    const id = Number(value);
    return Number.isSafeInteger(id) ? id : null;
}

function isUniqueConstraint(error) {
    return error.code === "23505";
}

async function listBooks(req, res, next) {
    try {
        const search = req.query.search;

        if (search !== undefined && typeof search !== "string") {
            return res.status(400).json({ message: "search must be a single text value." });
        }

        const term = search ? `%${search.trim()}%` : "";

        const result = term
            ? await query(
                `SELECT ${BOOK_COLUMNS}
                 FROM books
                 WHERE isbn ILIKE $1 OR title ILIKE $1 OR author ILIKE $1
                 ORDER BY id DESC`,
                [term]
            )
            : await query(
                `SELECT ${BOOK_COLUMNS} FROM books ORDER BY id DESC`
            );

        return res.status(200).json({ books: result.rows });
    } catch (error) {
        return next(error);
    }
}

async function createBook(req, res, next) {
    const validation = validateBookInput(req.body, true);

    if (validation.error) {
        return res.status(400).json({ message: validation.error });
    }

    const { book } = validation;

    try {
        const result = await query(
            `INSERT INTO books (
                isbn, title, author, category, publisher,
                total_copies, available_copies
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             RETURNING ${BOOK_COLUMNS}`,
            [
                book.isbn,
                book.title,
                book.author,
                book.category,
                book.publisher,
                book.total_copies,
                book.available_copies
            ]
        );

        return res.status(201).json({ book: result.rows[0] });
    } catch (error) {
        if (isUniqueConstraint(error)) {
            return res.status(409).json({
                message: "A book with that ISBN already exists."
            });
        }
        return next(error);
    }
}

async function updateBook(req, res, next) {
    const id = parseBookId(req.params.id);

    if (id === null) {
        return res.status(400).json({
            message: "Book ID must be a positive whole number."
        });
    }

    const validation = validateBookInput(req.body, false);

    if (validation.error) {
        return res.status(400).json({ message: validation.error });
    }

    const { book } = validation;

    try {
        const result = await withTransaction(async (client) => {
            const existing = await client.query(
                "SELECT id FROM books WHERE id = $1 FOR UPDATE",
                [id]
            );

            if (existing.rowCount === 0) {
                return { error: "book_not_found" };
            }

            const duplicate = await client.query(
                "SELECT id FROM books WHERE LOWER(isbn) = LOWER($1) AND id <> $2",
                [book.isbn, id]
            );

            if (duplicate.rowCount > 0) {
                return { error: "duplicate_isbn" };
            }

            const issuedResult = await client.query(
                `SELECT COUNT(*) AS issued_count
                 FROM book_issues
                 WHERE book_id = $1 AND status = 'issued'`,
                [id]
            );

            const issuedCount = Number(issuedResult.rows[0].issued_count);

            if (book.total_copies < issuedCount) {
                return { error: "total_below_issued", issuedCount };
            }

            const availableCopies = book.total_copies - issuedCount;

            const updated = await client.query(
                `UPDATE books
                 SET isbn = $1, title = $2, author = $3,
                     category = $4, publisher = $5,
                     total_copies = $6, available_copies = $7
                 WHERE id = $8
                 RETURNING ${BOOK_COLUMNS}`,
                [
                    book.isbn,
                    book.title,
                    book.author,
                    book.category,
                    book.publisher,
                    book.total_copies,
                    availableCopies,
                    id
                ]
            );

            return { book: updated.rows[0] };
        });

        if (result.error === "book_not_found") {
            return res.status(404).json({ message: "Book not found." });
        }

        if (result.error === "total_below_issued") {
            return res.status(409).json({
                message: `Total copies cannot be lower than the ${result.issuedCount} currently issued copies.`
            });
        }

        if (result.error === "duplicate_isbn") {
            return res.status(409).json({
                message: "A book with that ISBN already exists."
            });
        }

        return res.status(200).json({ book: result.book });
    } catch (error) {
        if (isUniqueConstraint(error)) {
            return res.status(409).json({
                message: "A book with that ISBN already exists."
            });
        }
        return next(error);
    }
}

async function deleteBook(req, res, next) {
    const id = parseBookId(req.params.id);

    if (id === null) {
        return res.status(400).json({
            message: "Book ID must be a positive whole number."
        });
    }

    try {
        const result = await query(
            "DELETE FROM books WHERE id = $1",
            [id]
        );

        if (result.rowCount === 0) {
            return res.status(404).json({ message: "Book not found." });
        }

        return res.status(200).json({
            message: "Book deleted successfully."
        });
    } catch (error) {
        if (error.code === "23503") {
            return res.status(409).json({
                message: "This book is referenced by issue records and cannot be deleted."
            });
        }
        return next(error);
    }
}

module.exports = { listBooks, createBook, updateBook, deleteBook };
