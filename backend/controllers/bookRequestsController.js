
const { query, withTransaction } = require("../database/postgres");

const STUDENT_REQUEST_SELECT = `
    SELECT
        request.id,
        request.book_id,
        book.title AS book_title,
        book.author,
        book.category,
        request.request_date,
        request.status,
        request.processed_at
    FROM book_requests AS request
    JOIN books AS book ON book.id = request.book_id
`;

const ADMIN_REQUEST_SELECT = `
    SELECT
        request.id,
        request.student_id,
        student.usn AS student_usn,
        student.name AS student_name,
        request.book_id,
        book.isbn AS book_isbn,
        book.title AS book_title,
        book.author,
        book.category,
        book.available_copies,
        request.request_date,
        request.status,
        request.processed_at
    FROM book_requests AS request
    JOIN students AS student ON student.id = request.student_id
    JOIN books AS book ON book.id = request.book_id
`;

function parsePositiveId(value) {
    if (
        (typeof value !== "number" && typeof value !== "string") ||
        (typeof value === "string" && !/^[1-9]\d*$/.test(value))
    ) {
        return null;
    }

    const id = Number(value);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function validateSearch(value) {
    if (
        value !== undefined &&
        (typeof value !== "string" || value.trim().length > 100)
    ) {
        return {
            error: "search must be a single text value no longer than 100 characters."
        };
    }

    return {
        term: typeof value === "string" ? value.trim() : ""
    };
}

async function listAvailableBooks(req, res, next) {
    const search = validateSearch(req.query.search);

    if (search.error) {
        return res.status(400).json({ message: search.error });
    }

    try {
        const parameters = [];
        let sql = `
            SELECT id, title, author, category, available_copies
            FROM books
            WHERE available_copies > 0
        `;

        if (search.term) {
            parameters.push(`%${search.term}%`);
            sql += `
                AND (
                    title ILIKE $1
                    OR author ILIKE $1
                    OR category ILIKE $1
                )
            `;
        }

        sql += " ORDER BY LOWER(title), id";

        const result = await query(sql, parameters);

        return res.status(200).json({
            books: result.rows
        });
    } catch (error) {
        return next(error);
    }
}

async function listOwnRequests(req, res, next) {
    try {
        const result = await query(
            `${STUDENT_REQUEST_SELECT}
             WHERE request.student_id = $1
             ORDER BY request.id DESC`,
            [req.auth.id]
        );

        return res.status(200).json({
            requests: result.rows
        });
    } catch (error) {
        return next(error);
    }
}

async function createStudentRequest(req, res, next) {
    const body = req.body;

    if (!body || typeof body !== "object" || Array.isArray(body)) {
        return res.status(400).json({
            message: "A book_id is required."
        });
    }

    const bookId = parsePositiveId(body.book_id);

    if (bookId === null) {
        return res.status(400).json({
            message: "book_id must be a positive whole number."
        });
    }

    try {
        const result = await withTransaction(async (client) => {
            const student = await client.query(
                "SELECT id FROM students WHERE id = $1",
                [req.auth.id]
            );

            if (student.rowCount === 0) {
                return { error: "student_not_found" };
            }

            const book = await client.query(
                `SELECT id, available_copies
                 FROM books
                 WHERE id = $1
                 FOR UPDATE`,
                [bookId]
            );

            if (book.rowCount === 0) {
                return { error: "book_not_found" };
            }

            if (book.rows[0].available_copies < 1) {
                return { error: "book_unavailable" };
            }

            const inserted = await client.query(
                `INSERT INTO book_requests (student_id, book_id)
                 VALUES ($1, $2)
                 RETURNING id`,
                [req.auth.id, bookId]
            );

            const requestResult = await client.query(
                `${STUDENT_REQUEST_SELECT}
                 WHERE request.id = $1`,
                [inserted.rows[0].id]
            );

            return { request: requestResult.rows[0] };
        });

        if (result.error === "student_not_found") {
            return res.status(404).json({
                message: "Student account not found."
            });
        }

        if (result.error === "book_not_found") {
            return res.status(404).json({
                message: "Book not found."
            });
        }

        if (result.error === "book_unavailable") {
            return res.status(409).json({
                message: "This book is no longer available to request."
            });
        }

        return res.status(201).json({
            message: "Book request submitted.",
            request: result.request
        });
    } catch (error) {
        if (error.code === "23505") {
            return res.status(409).json({
                message: "You already have a pending request for this book."
            });
        }

        if (error.code === "23503") {
            return res.status(404).json({
                message: "The student or book record no longer exists."
            });
        }

        return next(error);
    }
}

async function listAllRequests(req, res, next) {
    try {
        const result = await query(
            `${ADMIN_REQUEST_SELECT}
             ORDER BY request.id DESC`
        );

        return res.status(200).json({
            requests: result.rows
        });
    } catch (error) {
        return next(error);
    }
}

async function processRequest(req, res, next) {
    const requestId = parsePositiveId(req.params.id);

    if (requestId === null) {
        return res.status(400).json({
            message: "Request ID must be a positive whole number."
        });
    }

    if (
        !req.body ||
        typeof req.body !== "object" ||
        Array.isArray(req.body) ||
        !["Approved", "Rejected"].includes(req.body.status)
    ) {
        return res.status(400).json({
            message: "status must be Approved or Rejected."
        });
    }

    const status = req.body.status;

    try {
        const result = await withTransaction(async (client) => {
            const requestResult = await client.query(
                `SELECT id, book_id, status
                 FROM book_requests
                 WHERE id = $1
                 FOR UPDATE`,
                [requestId]
            );

            if (requestResult.rowCount === 0) {
                return { error: "request_not_found" };
            }

            const request = requestResult.rows[0];

            if (request.status !== "Pending") {
                return { error: "already_processed" };
            }

            if (status === "Approved") {
                const book = await client.query(
                    `SELECT available_copies
                     FROM books
                     WHERE id = $1
                     FOR UPDATE`,
                    [request.book_id]
                );

                if (
                    book.rowCount === 0 ||
                    book.rows[0].available_copies < 1
                ) {
                    return { error: "book_unavailable" };
                }
            }

            const updated = await client.query(
                `UPDATE book_requests
                 SET status = $1,
                     processed_at = CURRENT_TIMESTAMP
                 WHERE id = $2
                   AND status = 'Pending'
                   AND processed_at IS NULL`,
                [status, requestId]
            );

            if (updated.rowCount !== 1) {
                return { error: "already_processed" };
            }

            const finalRequest = await client.query(
                `${ADMIN_REQUEST_SELECT}
                 WHERE request.id = $1`,
                [requestId]
            );

            return { request: finalRequest.rows[0] };
        });

        if (result.error === "request_not_found") {
            return res.status(404).json({
                message: "Book request not found."
            });
        }

        if (result.error === "already_processed") {
            return res.status(409).json({
                message: "This book request has already been processed."
            });
        }

        if (result.error === "book_unavailable") {
            return res.status(409).json({
                message: "This book is no longer available. The request remains pending."
            });
        }

        return res.status(200).json({
            message: `Book request ${status.toLowerCase()}.`,
            request: result.request
        });
    } catch (error) {
        return next(error);
    }
}

module.exports = {
    listAvailableBooks,
    listOwnRequests,
    createStudentRequest,
    listAllRequests,
    processRequest
};
