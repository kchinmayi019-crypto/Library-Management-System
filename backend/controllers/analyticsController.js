
const { withTransaction } = require("../database/postgres");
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
            WHERE status = 'issued' AND due_date < CURRENT_DATE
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
    ) AS activities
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

    return (
        Number.isFinite(parsed.getTime()) &&
        parsed.toISOString().slice(0, 10) === value
    );
}

function parseDateRange(query) {
    const hasStart = query.start_date !== undefined;
    const hasEnd = query.end_date !== undefined;

    if (hasStart !== hasEnd) {
        return {
            error: "start_date and end_date must be provided together."
        };
    }

    if (!hasStart) {
        return defaultDateRange();
    }

    if (
        !isValidDate(query.start_date) ||
        !isValidDate(query.end_date)
    ) {
        return {
            error: "start_date and end_date must be valid dates in YYYY-MM-DD format."
        };
    }

    if (query.start_date > query.end_date) {
        return {
            error: "start_date must be on or before end_date."
        };
    }

    return {
        startDate: query.start_date,
        endDate: query.end_date
    };
}

function isSingleQueryValue(value) {
    return value === undefined || typeof value === "string";
}

async function getDashboardSummary(req, res, next) {
    try {
        const data = await withTransaction(async (client) => {
            await refreshOverdueFines(undefined, client);

            const summaryResult = await client.query(
                DASHBOARD_SUMMARY_QUERY
            );

            const activityResult = await client.query(
                DASHBOARD_ACTIVITY_QUERY
            );

            const row = summaryResult.rows[0];

            return {
                summary: {
                    total_books: Number(row.total_books),
                    total_available_copies: Number(row.total_available_copies),
                    total_registered_students: Number(row.total_students),
                    currently_issued_books: Number(row.currently_issued_books),
                    returned_books: Number(row.returned_books),
                    overdue_books: Number(row.overdue_books),
                    total_fines_collected:
                        Number(row.total_fines_collected_paise) / 100,
                    pending_fine_amount:
                        Number(row.pending_fine_amount_paise) / 100
                },
                recent_activities: activityResult.rows
            };
        });

        return res.status(200).json(data);
    } catch (error) {
        return next(error);
    }
}

async function getReports(req, res, next) {
    if (
        !isSingleQueryValue(req.query.start_date) ||
        !isSingleQueryValue(req.query.end_date)
    ) {
        return res.status(400).json({
            message: "Date parameters must be single text values."
        });
    }

    const dateRange = parseDateRange(req.query);

    if (dateRange.error) {
        return res.status(400).json({
            message: dateRange.error
        });
    }

    try {
        const report = await withTransaction(async (client) => {
            await refreshOverdueFines(undefined, client);

            const mostBorrowedResult = await client.query(
                `SELECT
                    book.id,
                    book.isbn,
                    book.title,
                    book.author,
                    COUNT(issue.id)::INTEGER AS borrow_count
                 FROM book_issues AS issue
                 JOIN books AS book ON book.id = issue.book_id
                 WHERE issue.issue_date >= $1
                   AND issue.issue_date <= $2
                 GROUP BY book.id, book.isbn, book.title, book.author
                 ORDER BY borrow_count DESC, LOWER(book.title) ASC
                 LIMIT 10`,
                [dateRange.startDate, dateRange.endDate]
            );

            const recentIssuesResult = await client.query(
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
                 WHERE issue.issue_date >= $1
                   AND issue.issue_date <= $2
                 ORDER BY issue.issue_date DESC, issue.id DESC
                 LIMIT 10`,
                [dateRange.startDate, dateRange.endDate]
            );

            const recentReturnsResult = await client.query(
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
                   AND issue.return_date >= $1
                   AND issue.return_date <= $2
                 ORDER BY issue.return_date DESC, issue.id DESC
                 LIMIT 10`,
                [dateRange.startDate, dateRange.endDate]
            );

            const pendingFinesResult = await client.query(
                `SELECT
                    student.id,
                    student.name,
                    student.usn,
                    COUNT(fine.id)::INTEGER AS pending_fine_count,
                    SUM(
                        fine.total_amount_paise - fine.amount_paid_paise
                    ) AS pending_amount_paise
                 FROM fines AS fine
                 JOIN book_issues AS issue ON issue.id = fine.issue_id
                 JOIN students AS student ON student.id = issue.student_id
                 WHERE fine.payment_status = 'Pending'
                 GROUP BY student.id, student.name, student.usn
                 ORDER BY pending_amount_paise DESC, LOWER(student.name) ASC
                 LIMIT 10`
            );

            const monthlyBorrowingResult = await client.query(
                `SELECT
                    TO_CHAR(
                        DATE_TRUNC('month', issue_date),
                        'YYYY-MM'
                    ) AS month,
                    COUNT(*)::INTEGER AS borrow_count
                 FROM book_issues
                 WHERE issue_date >= $1
                   AND issue_date <= $2
                 GROUP BY DATE_TRUNC('month', issue_date)
                 ORDER BY DATE_TRUNC('month', issue_date) ASC`,
                [dateRange.startDate, dateRange.endDate]
            );

            const studentsWithPendingFines =
                pendingFinesResult.rows.map((student) => ({
                    id: student.id,
                    name: student.name,
                    usn: student.usn,
                    pending_fine_count: student.pending_fine_count,
                    pending_amount:
                        Number(student.pending_amount_paise) / 100
                }));

            return {
                date_range: {
                    start_date: dateRange.startDate,
                    end_date: dateRange.endDate
                },
                most_borrowed_books: mostBorrowedResult.rows,
                recent_issues: recentIssuesResult.rows,
                recent_returns: recentReturnsResult.rows,
                students_with_pending_fines: studentsWithPendingFines,
                monthly_borrowing: monthlyBorrowingResult.rows
            };
        });

        return res.status(200).json(report);
    } catch (error) {
        return next(error);
    }
}

module.exports = {
    getDashboardSummary,
    getReports
};
