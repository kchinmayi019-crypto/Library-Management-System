const db = require("../database/connection").getDatabase();
const { refreshOverdueFines } = require("../services/fineService");

const DASHBOARD_SUMMARY_QUERY = `
    SELECT
        (SELECT COUNT(*) FROM books) AS total_books,
        (SELECT COALESCE(SUM(available_copies), 0) FROM books) AS total_available_copies,
        (SELECT COUNT(*) FROM students) AS total_students,
        (SELECT COUNT(*) FROM book_issues WHERE status = 'issued') AS currently_issued_books,
        (SELECT COUNT(*) FROM book_issues WHERE status = 'returned') AS returned_books,
        (
            SELECT COUNT(*)
            FROM book_issues
            WHERE status = 'issued' AND due_date < date('now')
        ) AS overdue_books,
        (
            SELECT COALESCE(SUM(amount_paise), 0)
            FROM fine_payments
        ) AS total_fines_collected_paise,
        (
            SELECT COALESCE(SUM(total_amount_paise - amount_paid_paise), 0)
            FROM fines
            WHERE payment_status = 'Pending'
        ) AS pending_fine_amount_paise
`;

const DASHBOARD_ACTIVITY_QUERY = `
    SELECT activity_type, issue_id, student_name, book_title, activity_date
    FROM (
        SELECT
            'issued' AS activity_type,
            issue.id AS issue_id,
            student.name AS student_name,
            book.title AS book_title,
            issue.issue_date AS activity_date
        FROM book_issues AS issue
        JOIN students AS student ON student.id = issue.student_id
        JOIN books AS book ON book.id = issue.book_id

        UNION ALL

        SELECT
            'returned' AS activity_type,
            issue.id AS issue_id,
            student.name AS student_name,
            book.title AS book_title,
            issue.return_date AS activity_date
        FROM book_issues AS issue
        JOIN students AS student ON student.id = issue.student_id
        JOIN books AS book ON book.id = issue.book_id
        WHERE issue.status = 'returned'
    )
    ORDER BY activity_date DESC, issue_id DESC, activity_type ASC
    LIMIT 8
`;

function defaultDateRange() {
    const end = new Date();
    const start = new Date(end);
    start.setUTCDate(1);
    start.setUTCMonth(start.getUTCMonth() - 11);

    return {
        startDate: start.toISOString().slice(0, 10),
        endDate: end.toISOString().slice(0, 10)
    };
}

function isValidDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return false;
    }

    const parsed = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function parseDateRange(query) {
    const hasStart = query.start_date !== undefined;
    const hasEnd = query.end_date !== undefined;
    if (hasStart !== hasEnd) {
        return { error: "start_date and end_date must be provided together." };
    }

    if (!hasStart) {
        return defaultDateRange();
    }
    if (!isValidDate(query.start_date) || !isValidDate(query.end_date)) {
        return { error: "start_date and end_date must be valid dates in YYYY-MM-DD format." };
    }
    if (query.start_date > query.end_date) {
        return { error: "start_date must be on or before end_date." };
    }

    return { startDate: query.start_date, endDate: query.end_date };
}

function isSingleQueryValue(value) {
    return value === undefined || typeof value === "string";
}

const getDashboardSummaryTransaction = db.transaction(() => {
    refreshOverdueFines();
    const row = db.prepare(DASHBOARD_SUMMARY_QUERY).get();
    const activities = db.prepare(DASHBOARD_ACTIVITY_QUERY).all();

    return {
        summary: {
            total_books: row.total_books,
            total_available_copies: row.total_available_copies,
            total_registered_students: row.total_students,
            currently_issued_books: row.currently_issued_books,
            returned_books: row.returned_books,
            overdue_books: row.overdue_books,
            total_fines_collected: row.total_fines_collected_paise / 100,
            pending_fine_amount: row.pending_fine_amount_paise / 100
        },
        recent_activities: activities
    };
}).immediate;

function getDashboardSummary(req, res, next) {
    try {
        return res.status(200).json(getDashboardSummaryTransaction());
    } catch (error) {
        return next(error);
    }
}

const getReportsTransaction = db.transaction((startDate, endDate) => {
    refreshOverdueFines();

    const mostBorrowedBooks = db
        .prepare(
            `SELECT
                book.id,
                book.isbn,
                book.title,
                book.author,
                COUNT(issue.id) AS borrow_count
             FROM book_issues AS issue
             JOIN books AS book ON book.id = issue.book_id
             WHERE issue.issue_date >= ? AND issue.issue_date <= ?
             GROUP BY book.id, book.isbn, book.title, book.author
             ORDER BY borrow_count DESC, book.title COLLATE NOCASE ASC
             LIMIT 10`
        )
        .all(startDate, endDate);

    const recentIssues = db
        .prepare(
            `SELECT
                issue.id,
                student.name AS student_name,
                student.usn,
                book.title AS book_title,
                book.isbn,
                issue.issue_date,
                issue.due_date,
                issue.status
             FROM book_issues AS issue
             JOIN students AS student ON student.id = issue.student_id
             JOIN books AS book ON book.id = issue.book_id
             WHERE issue.issue_date >= ? AND issue.issue_date <= ?
             ORDER BY issue.issue_date DESC, issue.id DESC
             LIMIT 10`
        )
        .all(startDate, endDate);

    const recentReturns = db
        .prepare(
            `SELECT
                issue.id,
                student.name AS student_name,
                student.usn,
                book.title AS book_title,
                book.isbn,
                issue.issue_date,
                issue.due_date,
                issue.return_date
             FROM book_issues AS issue
             JOIN students AS student ON student.id = issue.student_id
             JOIN books AS book ON book.id = issue.book_id
             WHERE issue.status = 'returned'
               AND issue.return_date >= ? AND issue.return_date <= ?
             ORDER BY issue.return_date DESC, issue.id DESC
             LIMIT 10`
        )
        .all(startDate, endDate);

    const studentsWithPendingFines = db
        .prepare(
            `SELECT
                student.id,
                student.name,
                student.usn,
                COUNT(fine.id) AS pending_fine_count,
                SUM(fine.total_amount_paise - fine.amount_paid_paise) AS pending_amount_paise
             FROM fines AS fine
             JOIN book_issues AS issue ON issue.id = fine.issue_id
             JOIN students AS student ON student.id = issue.student_id
             WHERE fine.payment_status = 'Pending'
             GROUP BY student.id, student.name, student.usn
             ORDER BY pending_amount_paise DESC, student.name COLLATE NOCASE ASC
             LIMIT 10`
        )
        .all()
        .map((student) => ({
            id: student.id,
            name: student.name,
            usn: student.usn,
            pending_fine_count: student.pending_fine_count,
            pending_amount: student.pending_amount_paise / 100
        }));

    const monthlyBorrowing = db
        .prepare(
            `SELECT
                strftime('%Y-%m', issue_date) AS month,
                COUNT(*) AS borrow_count
             FROM book_issues
             WHERE issue_date >= ? AND issue_date <= ?
             GROUP BY strftime('%Y-%m', issue_date)
             ORDER BY month ASC`
        )
        .all(startDate, endDate);

    return {
        date_range: { start_date: startDate, end_date: endDate },
        most_borrowed_books: mostBorrowedBooks,
        recent_issues: recentIssues,
        recent_returns: recentReturns,
        students_with_pending_fines: studentsWithPendingFines,
        monthly_borrowing: monthlyBorrowing
    };
}).immediate;

function getReports(req, res, next) {
    if (!isSingleQueryValue(req.query.start_date) || !isSingleQueryValue(req.query.end_date)) {
        return res.status(400).json({ message: "Date parameters must be single text values." });
    }

    const dateRange = parseDateRange(req.query);
    if (dateRange.error) {
        return res.status(400).json({ message: dateRange.error });
    }

    try {
        return res.status(200).json(
            getReportsTransaction(dateRange.startDate, dateRange.endDate)
        );
    } catch (error) {
        return next(error);
    }
}

module.exports = { getDashboardSummary, getReports };
