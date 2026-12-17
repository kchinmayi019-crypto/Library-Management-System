
const { query } = require("../database/postgres");
const { FINE_RATE_PER_DAY } = require("../config/fineConfig");

async function refreshOverdueFines(studentId, client = null) {
    const execute = client
        ? client.query.bind(client)
        : query;

    const parameters = [];
    let studentCondition = "";

    if (studentId !== undefined) {
        parameters.push(studentId);
        studentCondition = " AND issue.student_id = $1";
    }

    const overdueResult = await execute(
        `SELECT
            issue.id,
            (COALESCE(issue.return_date, CURRENT_DATE) - issue.due_date)::INTEGER
                AS overdue_days
         FROM book_issues AS issue
         WHERE COALESCE(issue.return_date, CURRENT_DATE) > issue.due_date
         ${studentCondition}`,
        parameters
    );

    const dailyRatePaise = FINE_RATE_PER_DAY * 100;

    for (const issue of overdueResult.rows) {
        const totalAmountPaise = issue.overdue_days * dailyRatePaise;

        await execute(
            `INSERT INTO fines (
                issue_id,
                overdue_days,
                daily_rate_paise,
                total_amount_paise,
                amount_paid_paise,
                payment_status
             )
             VALUES ($1, $2, $3, $4, 0, 'Pending')
             ON CONFLICT (issue_id)
             DO UPDATE SET
                overdue_days = EXCLUDED.overdue_days,
                total_amount_paise =
                    EXCLUDED.overdue_days * fines.daily_rate_paise,
                payment_status = CASE
                    WHEN fines.amount_paid_paise =
                         EXCLUDED.overdue_days * fines.daily_rate_paise
                    THEN 'Paid'
                    ELSE 'Pending'
                END,
                updated_at = CURRENT_TIMESTAMP`,
            [
                issue.id,
                issue.overdue_days,
                dailyRatePaise,
                totalAmountPaise
            ]
        );
    }
}

module.exports = { refreshOverdueFines };
