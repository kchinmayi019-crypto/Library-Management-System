
const { query, withTransaction } = require("../database/postgres");
const { refreshOverdueFines } = require("../services/fineService");

async function getOwnStudentData(req, res, next) {
    try {
        const data = await withTransaction(async (client) => {
            await refreshOverdueFines(req.auth.id, client);

            const studentResult = await client.query(
                `SELECT id, usn, name, email, phone, department, created_at
                 FROM students
                 WHERE id = $1`,
                [req.auth.id]
            );

            const student = studentResult.rows[0];

            if (!student) {
                return { error: "student_not_found" };
            }

            const issuesResult = await client.query(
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
                 WHERE issue.student_id = $1
                 ORDER BY issue.id DESC`,
                [req.auth.id]
            );

            const fineResult = await client.query(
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
                 WHERE issue.student_id = $1
                 ORDER BY fine.id DESC`,
                [req.auth.id]
            );

            const paymentsResult = await client.query(
                `SELECT
                    payment.id,
                    payment.fine_id,
                    payment.amount_paise,
                    payment.paid_at
                 FROM fine_payments AS payment
                 JOIN fines AS fine ON fine.id = payment.fine_id
                 JOIN book_issues AS issue ON issue.id = fine.issue_id
                 WHERE issue.student_id = $1
                 ORDER BY payment.id DESC`,
                [req.auth.id]
            );

            const paymentsByFine = new Map();

            for (const payment of paymentsResult.rows) {
                const finePayments =
                    paymentsByFine.get(payment.fine_id) || [];

                finePayments.push({
                    id: payment.id,
                    amount: Number(payment.amount_paise) / 100,
                    paid_at: payment.paid_at
                });

                paymentsByFine.set(payment.fine_id, finePayments);
            }

            const fines = fineResult.rows.map((fine) => ({
                id: fine.id,
                issue_id: fine.issue_id,
                book_title: fine.book_title,
                due_date: fine.due_date,
                return_date: fine.return_date,
                overdue_days: fine.overdue_days,
                total_fine: Number(fine.total_amount_paise) / 100,
                amount_paid: Number(fine.amount_paid_paise) / 100,
                balance: Number(fine.balance_paise) / 100,
                payment_status: fine.payment_status,
                payments: paymentsByFine.get(fine.id) || []
            }));

            return {
                student,
                issues: issuesResult.rows,
                fines
            };
        });

        if (data.error === "student_not_found") {
            return res.status(404).json({
                message: "Student account not found."
            });
        }

        return res.status(200).json({
            student: data.student,
            issues: data.issues,
            fines: data.fines
        });
    } catch (error) {
        return next(error);
    }
}

module.exports = { getOwnStudentData };
