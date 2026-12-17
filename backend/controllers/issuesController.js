
const { query, withTransaction } = require("../database/postgres");

const ISSUE_SELECT = `
    SELECT
        issue.id,
        issue.student_id,
        student.usn,
        student.name AS student_name,
        issue.book_id,
        book.isbn,
        book.title AS book_title,
        issue.issue_date,
        issue.due_date,
        issue.return_date,
        issue.status
    FROM book_issues AS issue
    JOIN students AS student ON student.id = issue.student_id
    JOIN books AS book ON book.id = issue.book_id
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

async function listIssues(req, res, next) {
    try {
        const search = req.query.search;

        if (search !== undefined && typeof search !== "string") {
            return res.status(400).json({
                message: "search must be a single text value."
            });
        }

        const status = req.query.status;

        if (
            status !== undefined &&
            (typeof status !== "string" ||
                !["issued", "returned"].includes(status))
        ) {
            return res.status(400).json({
                message: "status must be issued or returned."
            });
        }

        const conditions = [];
        const parameters = [];

        if (search && search.trim()) {
            parameters.push(`%${search.trim()}%`);
            conditions.push(`(
                student.usn ILIKE $${parameters.length}
                OR student.name ILIKE $${parameters.length}
                OR book.isbn ILIKE $${parameters.length}
                OR book.title ILIKE $${parameters.length}
            )`);
        }

        if (status !== undefined) {
            parameters.push(status);
            conditions.push(`issue.status = $${parameters.length}`);
        }

        let sql = ISSUE_SELECT;

        if (conditions.length) {
            sql += ` WHERE ${conditions.join(" AND ")}`;
        }

        sql += " ORDER BY issue.id DESC";

        const result = await query(sql, parameters);

        return res.status(200).json({ issues: result.rows });
    } catch (error) {
        return next(error);
    }
}

async function createIssue(req, res, next) {
    if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
        return res.status(400).json({
            message: "Student and book IDs are required."
        });
    }

    const studentId = parsePositiveId(req.body.student_id);
    const bookId = parsePositiveId(req.body.book_id);

    if (studentId === null || bookId === null) {
        return res.status(400).json({
            message: "student_id and book_id must be positive whole numbers."
        });
    }

    try {
        const result = await withTransaction(async (client) => {
            const student = await client.query(
                "SELECT id FROM students WHERE id = $1",
                [studentId]
            );

            if (student.rowCount === 0) {
                return { error: "student_not_found" };
            }

            // Lock the book row to prevent simultaneous issues
            // from exceeding the available inventory.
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
                return { error: "no_copies_available" };
            }

            const inserted = await client.query(
                `INSERT INTO book_issues (
                    student_id,
                    book_id,
                    issue_date,
                    due_date,
                    return_date,
                    status
                 )
                 VALUES (
                    $1,
                    $2,
                    CURRENT_DATE,
                    CURRENT_DATE + 14,
                    NULL,
                    'issued'
                 )
                 RETURNING id`,
                [studentId, bookId]
            );

            const issueResult = await client.query(
                `${ISSUE_SELECT} WHERE issue.id = $1`,
                [inserted.rows[0].id]
            );

            return { issue: issueResult.rows[0] };
        });

        if (result.error === "student_not_found") {
            return res.status(404).json({ message: "Student not found." });
        }

        if (result.error === "book_not_found") {
            return res.status(404).json({ message: "Book not found." });
        }

        if (result.error === "no_copies_available") {
            return res.status(409).json({
                message: "No copies of this book are currently available."
            });
        }

        return res.status(201).json({
            message: "Book issued successfully.",
            issue: result.issue
        });
    } catch (error) {
        return next(error);
    }
}

async function returnIssue(req, res, next) {
    const issueId = parsePositiveId(req.params.id);

    if (issueId === null) {
        return res.status(400).json({
            message: "Issue ID must be a positive whole number."
        });
    }

    try {
        const result = await withTransaction(async (client) => {
            const issue = await client.query(
                `SELECT id, book_id, status
                 FROM book_issues
                 WHERE id = $1
                 FOR UPDATE`,
                [issueId]
            );

            if (issue.rowCount === 0) {
                return { error: "issue_not_found" };
            }

            if (issue.rows[0].status !== "issued") {
                return { error: "already_returned" };
            }

            const book = await client.query(
                `SELECT total_copies, available_copies
                 FROM books
                 WHERE id = $1
                 FOR UPDATE`,
                [issue.rows[0].book_id]
            );

            if (book.rowCount === 0) {
                return { error: "book_not_found" };
            }

            if (
                book.rows[0].available_copies >=
                book.rows[0].total_copies
            ) {
                return { error: "availability_at_limit" };
            }

            await client.query(
                `UPDATE book_issues
                 SET return_date = CURRENT_DATE,
                     status = 'returned'
                 WHERE id = $1 AND status = 'issued'`,
                [issueId]
            );

            const updated = await client.query(
                `${ISSUE_SELECT} WHERE issue.id = $1`,
                [issueId]
            );

            return { issue: updated.rows[0] };
        });

        if (result.error === "issue_not_found") {
            return res.status(404).json({
                message: "Issue record not found."
            });
        }

        if (result.error === "already_returned") {
            return res.status(409).json({
                message: "This issue has already been returned."
            });
        }

        if (result.error === "book_not_found") {
            return res.status(409).json({
                message: "The book for this issue no longer exists."
            });
        }

        if (result.error === "availability_at_limit") {
            return res.status(409).json({
                message: "Book availability is already at its total copy count."
            });
        }

        return res.status(200).json({
            message: "Book returned successfully.",
            issue: result.issue
        });
    } catch (error) {
        return next(error);
    }
}

module.exports = { listIssues, createIssue, returnIssue };
