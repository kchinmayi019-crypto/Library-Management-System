const db = require("../database/connection");
const { FINE_RATE_PER_DAY } = require("../config/fineConfig");

function synchronizeOverdueFines() {
    const overdueIssues = db
        .prepare(
            `SELECT
                issue.id,
                CAST(
                    julianday(COALESCE(issue.return_date, date('now'))) -
                    julianday(issue.due_date)
                    AS INTEGER
                ) AS overdue_days
             FROM book_issues AS issue
             WHERE julianday(COALESCE(issue.return_date, date('now'))) >
                   julianday(issue.due_date)`
        )
        .all();
    const upsertFine = db.prepare(
        `INSERT INTO fines (
            issue_id, overdue_days, daily_rate_paise, total_amount_paise,
            amount_paid_paise, payment_status
        ) VALUES (?, ?, ?, ?, 0, 'Pending')
        ON CONFLICT(issue_id) DO UPDATE SET
            overdue_days = excluded.overdue_days,
            total_amount_paise = excluded.overdue_days * fines.daily_rate_paise,
            payment_status = CASE
                WHEN fines.amount_paid_paise =
                    excluded.overdue_days * fines.daily_rate_paise
                THEN 'Paid'
                ELSE 'Pending'
            END,
            updated_at = CURRENT_TIMESTAMP`
    );
    const dailyRatePaise = FINE_RATE_PER_DAY * 100;

    for (const issue of overdueIssues) {
        upsertFine.run(
            issue.id,
            issue.overdue_days,
            dailyRatePaise,
            issue.overdue_days * dailyRatePaise
        );
    }
}

const refreshOverdueFines = db.transaction(synchronizeOverdueFines).immediate;

module.exports = { refreshOverdueFines };
