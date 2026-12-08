const db = require("../database/connection");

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

function listIssues(req, res, next) {
    try {
        const search = req.query.search;
        if (search !== undefined && typeof search !== "string") {
            return res.status(400).json({ message: "search must be a single text value." });
        }
        const status = req.query.status;
        if (
            status !== undefined &&
            (typeof status !== "string" || !["issued", "returned"].includes(status))
        ) {
            return res.status(400).json({ message: "status must be issued or returned." });
        }

        const term = search ? `%${search.trim()}%` : "";
        let query = ISSUE_SELECT;
        const parameters = [];
        const conditions = [];

        if (term) {
            conditions.push(`(
                student.usn LIKE ? COLLATE NOCASE
                   OR student.name LIKE ? COLLATE NOCASE
                   OR book.isbn LIKE ? COLLATE NOCASE
                   OR book.title LIKE ? COLLATE NOCASE
            )`);
            parameters.push(term, term, term, term);
        }

        if (status !== undefined) {
            conditions.push("issue.status = ?");
            parameters.push(status);
        }

        if (conditions.length > 0) {
            query += ` WHERE ${conditions.join(" AND ")}`;
        }
        query += " ORDER BY issue.id DESC";
        const issues = db.prepare(query).all(...parameters);
        return res.status(200).json({ issues });
    } catch (error) {
        return next(error);
    }
}

const createIssueTransaction = db.transaction((studentId, bookId) => {
    const student = db.prepare("SELECT id FROM students WHERE id = ?").get(studentId);
    if (!student) {
        return { error: "student_not_found" };
    }

    const book = db
        .prepare("SELECT id, available_copies FROM books WHERE id = ?")
        .get(bookId);
    if (!book) {
        return { error: "book_not_found" };
    }
    if (book.available_copies < 1) {
        return { error: "no_copies_available" };
    }

    const availabilityUpdate = db
        .prepare(
            `UPDATE books
             SET available_copies = available_copies - 1
             WHERE id = ? AND available_copies > 0`
        )
        .run(bookId);
    if (availabilityUpdate.changes !== 1) {
        return { error: "no_copies_available" };
    }

    const result = db
        .prepare(
            `INSERT INTO book_issues (
                student_id, book_id, issue_date, due_date, return_date, status
            ) VALUES (?, ?, date('now'), date('now', '+14 days'), NULL, 'issued')`
        )
        .run(studentId, bookId);
    const issue = db.prepare(`${ISSUE_SELECT} WHERE issue.id = ?`).get(result.lastInsertRowid);

    return { issue };
}).immediate;

const returnIssueTransaction = db.transaction((issueId) => {
    const issue = db
        .prepare("SELECT id, book_id, status FROM book_issues WHERE id = ?")
        .get(issueId);
    if (!issue) {
        return { error: "issue_not_found" };
    }
    if (issue.status !== "issued") {
        return { error: "already_returned" };
    }

    const book = db
        .prepare("SELECT total_copies, available_copies FROM books WHERE id = ?")
        .get(issue.book_id);
    if (!book) {
        return { error: "book_not_found" };
    }
    if (book.available_copies >= book.total_copies) {
        return { error: "availability_at_limit" };
    }

    const returnedIssue = db
        .prepare(
            `UPDATE book_issues
             SET return_date = date('now'), status = 'returned'
             WHERE id = ? AND status = 'issued'`
        )
        .run(issueId);
    if (returnedIssue.changes !== 1) {
        return { error: "already_returned" };
    }

    const availabilityUpdate = db
        .prepare(
            `UPDATE books
             SET available_copies = available_copies + 1
             WHERE id = ? AND available_copies < total_copies`
        )
        .run(issue.book_id);
    if (availabilityUpdate.changes !== 1) {
        throw new Error("Book availability could not be updated for the returned issue.");
    }

    const updatedIssue = db.prepare(`${ISSUE_SELECT} WHERE issue.id = ?`).get(issueId);
    return { issue: updatedIssue };
}).immediate;

function returnIssue(req, res, next) {
    const issueId = parsePositiveId(req.params.id);
    if (issueId === null) {
        return res.status(400).json({ message: "Issue ID must be a positive whole number." });
    }

    try {
        const result = returnIssueTransaction(issueId);
        if (result.error === "issue_not_found") {
            return res.status(404).json({ message: "Issue record not found." });
        }
        if (result.error === "already_returned") {
            return res.status(409).json({ message: "This issue has already been returned." });
        }
        if (result.error === "book_not_found") {
            return res.status(409).json({ message: "The book for this issue no longer exists." });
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

function createIssue(req, res, next) {
    if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
        return res.status(400).json({ message: "Student and book IDs are required." });
    }

    const studentId = parsePositiveId(req.body.student_id);
    const bookId = parsePositiveId(req.body.book_id);
    if (studentId === null || bookId === null) {
        return res.status(400).json({
            message: "student_id and book_id must be positive whole numbers."
        });
    }

    try {
        const result = createIssueTransaction(studentId, bookId);

        if (result.error === "student_not_found") {
            return res.status(404).json({ message: "Student not found." });
        }
        if (result.error === "book_not_found") {
            return res.status(404).json({ message: "Book not found." });
        }
        if (result.error === "no_copies_available") {
            return res.status(409).json({ message: "No copies of this book are currently available." });
        }

        return res.status(201).json({
            message: "Book issued successfully.",
            issue: result.issue
        });
    } catch (error) {
        return next(error);
    }
}

module.exports = { listIssues, createIssue, returnIssue };
