const db = require("../database/connection").getDatabase();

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
    return error.code === "SQLITE_CONSTRAINT_UNIQUE";
}

function isForeignKeyConstraint(error) {
    return (
        error.code === "SQLITE_CONSTRAINT_FOREIGNKEY" ||
        (error.code === "SQLITE_CONSTRAINT_TRIGGER" &&
            error.message === "FOREIGN KEY constraint failed")
    );
}

function listBooks(req, res, next) {
    try {
        const search = req.query.search;
        if (search !== undefined && typeof search !== "string") {
            return res.status(400).json({ message: "search must be a single text value." });
        }

        const term = search ? `%${search.trim()}%` : "";
        const books = term
            ? db
                  .prepare(
                      `SELECT ${BOOK_COLUMNS}
                       FROM books
                       WHERE isbn LIKE ? COLLATE NOCASE
                          OR title LIKE ? COLLATE NOCASE
                          OR author LIKE ? COLLATE NOCASE
                       ORDER BY id DESC`
                  )
                  .all(term, term, term)
            : db
                  .prepare(`SELECT ${BOOK_COLUMNS} FROM books ORDER BY id DESC`)
                  .all();

        return res.status(200).json({ books });
    } catch (error) {
        return next(error);
    }
}

function createBook(req, res, next) {
    const validation = validateBookInput(req.body, true);
    if (validation.error) {
        return res.status(400).json({ message: validation.error });
    }

    const { book } = validation;
    try {
        const duplicate = db
            .prepare("SELECT id FROM books WHERE isbn = ? COLLATE NOCASE")
            .get(book.isbn);
        if (duplicate) {
            return res.status(409).json({ message: "A book with that ISBN already exists." });
        }

        const result = db
            .prepare(
                `INSERT INTO books (
                    isbn, title, author, category, publisher,
                    total_copies, available_copies
                ) VALUES (?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
                book.isbn,
                book.title,
                book.author,
                book.category,
                book.publisher,
                book.total_copies,
                book.available_copies
            );
        const createdBook = db
            .prepare(`SELECT ${BOOK_COLUMNS} FROM books WHERE id = ?`)
            .get(result.lastInsertRowid);

        return res.status(201).json({ book: createdBook });
    } catch (error) {
        if (isUniqueConstraint(error)) {
            return res.status(409).json({ message: "A book with that ISBN already exists." });
        }
        return next(error);
    }
}

const updateBookTransaction = db.transaction((id, book) => {
    const existingBook = db.prepare("SELECT id FROM books WHERE id = ?").get(id);
    if (!existingBook) {
        return { error: "book_not_found" };
    }

    const duplicate = db
        .prepare("SELECT id FROM books WHERE isbn = ? COLLATE NOCASE AND id <> ?")
        .get(book.isbn, id);
    if (duplicate) {
        return { error: "duplicate_isbn" };
    }

    const issuedCount = db
        .prepare(
            `SELECT COUNT(*) AS issued_count
             FROM book_issues
             WHERE book_id = ? AND status = 'issued'`
        )
        .get(id).issued_count;
    if (book.total_copies < issuedCount) {
        return { error: "total_below_issued", issuedCount };
    }

    const availableCopies = book.total_copies - issuedCount;
    db.prepare(
        `UPDATE books
         SET isbn = ?, title = ?, author = ?, category = ?, publisher = ?,
             total_copies = ?, available_copies = ?
         WHERE id = ?`
    ).run(
        book.isbn,
        book.title,
        book.author,
        book.category,
        book.publisher,
        book.total_copies,
        availableCopies,
        id
    );

    return {
        book: db.prepare(`SELECT ${BOOK_COLUMNS} FROM books WHERE id = ?`).get(id)
    };
}).immediate;

function updateBook(req, res, next) {
    const id = parseBookId(req.params.id);
    if (id === null) {
        return res.status(400).json({ message: "Book ID must be a positive whole number." });
    }

    const validation = validateBookInput(req.body, false);
    if (validation.error) {
        return res.status(400).json({ message: validation.error });
    }

    const { book } = validation;
    try {
        const result = updateBookTransaction(id, book);
        if (result.error === "book_not_found") {
            return res.status(404).json({ message: "Book not found." });
        }
        if (result.error === "total_below_issued") {
            return res.status(409).json({
                message: `Total copies cannot be lower than the ${result.issuedCount} currently issued copies.`
            });
        }
        if (result.error === "duplicate_isbn") {
            return res.status(409).json({ message: "A book with that ISBN already exists." });
        }

        return res.status(200).json({ book: result.book });
    } catch (error) {
        if (isUniqueConstraint(error)) {
            return res.status(409).json({ message: "A book with that ISBN already exists." });
        }
        if (
            error.code === "SQLITE_CONSTRAINT_TRIGGER" &&
            error.message.includes("Book inventory must match")
        ) {
            return res.status(409).json({
                message: "Book inventory changed; reload the book details and try again."
            });
        }
        return next(error);
    }
}

function deleteBook(req, res, next) {
    const id = parseBookId(req.params.id);
    if (id === null) {
        return res.status(400).json({ message: "Book ID must be a positive whole number." });
    }

    try {
        const result = db.prepare("DELETE FROM books WHERE id = ?").run(id);
        if (result.changes === 0) {
            return res.status(404).json({ message: "Book not found." });
        }

        return res.status(200).json({ message: "Book deleted successfully." });
    } catch (error) {
        if (isForeignKeyConstraint(error)) {
            return res.status(409).json({
                message: "This book is referenced by issue records and cannot be deleted."
            });
        }
        return next(error);
    }
}

module.exports = { listBooks, createBook, updateBook, deleteBook };
