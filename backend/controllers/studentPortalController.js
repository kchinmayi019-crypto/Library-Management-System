const db = require("../database/connection").getDatabase();
const { refreshOverdueFines } = require("../services/fineService");

function getOwnStudentData(req, res, next) {
    try {
        refreshOverdueFines(req.auth.id);

        const student = db
            .prepare(
                `SELECT id, usn, name, email, phone, department, created_at
                 FROM students
                 WHERE id = ?`
            )
            .get(req.auth.id);
        if (!student) {
            return res.status(404).json({ message: "Student account not found." });
        }

        const issues = db
            .prepare(
                `SELECT
                    issue.id,
                    book.isbn,
                    book.title AS book_title,
                    book.author,
                    issue.issue_date,
                    issue.due_date,
                    issue.return_date,
                    issue.status
                 FROM book_issues AS issue
                 JOIN books AS book ON book.id = issue.book_id
                 WHERE issue.student_id = ?
                 ORDER BY issue.id DESC`
            )
            .all(req.auth.id);

        const fineRows = db
            .prepare(
                `SELECT
                    fine.id,
                    issue.id AS issue_id,
                    book.title AS book_title,
                    issue.due_date,
                    issue.return_date,
                    fine.overdue_days,
                    fine.total_amount_paise,
                    fine.amount_paid_paise,
                    fine.total_amount_paise - fine.amount_paid_paise AS balance_paise,
                    fine.payment_status
                 FROM fines AS fine
                 JOIN book_issues AS issue ON issue.id = fine.issue_id
                 JOIN books AS book ON book.id = issue.book_id
                 WHERE issue.student_id = ?
                 ORDER BY fine.id DESC`
            )
            .all(req.auth.id);

        const payments = db
            .prepare(
                `SELECT payment.id, payment.fine_id, payment.amount_paise, payment.paid_at
                 FROM fine_payments AS payment
                 JOIN fines AS fine ON fine.id = payment.fine_id
                 JOIN book_issues AS issue ON issue.id = fine.issue_id
                 WHERE issue.student_id = ?
                 ORDER BY payment.id DESC`
            )
            .all(req.auth.id);
        const paymentsByFine = new Map();
        for (const payment of payments) {
            const finePayments = paymentsByFine.get(payment.fine_id) || [];
            finePayments.push({
                id: payment.id,
                amount: payment.amount_paise / 100,
                paid_at: payment.paid_at
            });
            paymentsByFine.set(payment.fine_id, finePayments);
        }

        const fines = fineRows.map((fine) => ({
            id: fine.id,
            issue_id: fine.issue_id,
            book_title: fine.book_title,
            due_date: fine.due_date,
            return_date: fine.return_date,
            overdue_days: fine.overdue_days,
            total_fine: fine.total_amount_paise / 100,
            amount_paid: fine.amount_paid_paise / 100,
            balance: fine.balance_paise / 100,
            payment_status: fine.payment_status,
            payments: paymentsByFine.get(fine.id) || []
        }));

        return res.status(200).json({ student, issues, fines });
    } catch (error) {
        return next(error);
    }
}

module.exports = { getOwnStudentData };
