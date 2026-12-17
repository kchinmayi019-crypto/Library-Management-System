
const { query, withTransaction } = require("../database/postgres");
const { refreshOverdueFines } = require("../services/fineService");

const FINE_COLUMNS = `
    SELECT
        fine.id,
        issue.id AS issue_id,
        student.name AS student_name,
        student.usn,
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
    JOIN students AS student ON student.id = issue.student_id
    JOIN books AS book ON book.id = issue.book_id
`;

function parsePositiveId(value) {
    if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) {
        return null;
    }

    const id = Number(value);
    return Number.isSafeInteger(id) ? id : null;
}

function parseAmountToPaise(value) {
    if (typeof value !== "string" && typeof value !== "number") {
        return null;
    }

    const match = String(value).trim().match(/^(\d+)(?:\.(\d{1,2}))?$/);

    if (!match) {
        return null;
    }

    const rupees = Number(match[1]);
    const paise = Number(
        `${match[1]}${(match[2] || "").padEnd(2, "0")}`
    );

    if (
        !Number.isSafeInteger(rupees) ||
        !Number.isSafeInteger(paise) ||
        paise <= 0
    ) {
        return null;
    }

    return paise;
}

function toFineResponse(fine) {
    return {
        id: fine.id,
        issue_id: fine.issue_id,
        student_name: fine.student_name,
        usn: fine.usn,
        book_title: fine.book_title,
        due_date: fine.due_date,
        return_date: fine.return_date,
        overdue_days: fine.overdue_days,
        total_fine: Number(fine.total_amount_paise) / 100,
        amount_paid: Number(fine.amount_paid_paise) / 100,
        balance: Number(fine.balance_paise) / 100,
        payment_status: fine.payment_status
    };
}

async function listFines(req, res, next) {
    const search = req.query.search;

    if (search !== undefined && typeof search !== "string") {
        return res.status(400).json({
            message: "search must be a single text value."
        });
    }

    const term = search ? `%${search.trim()}%` : "";

    try {
        const fines = await withTransaction(async (client) => {
            await refreshOverdueFines(undefined, client);

            const result = term
                ? await client.query(
                    `${FINE_COLUMNS}
                     WHERE student.name ILIKE $1
                        OR student.usn ILIKE $1
                        OR book.title ILIKE $1
                     ORDER BY issue.due_date ASC, fine.id ASC`,
                    [term]
                )
                : await client.query(
                    `${FINE_COLUMNS}
                     ORDER BY issue.due_date ASC, fine.id ASC`
                );

            return result.rows;
        });

        return res.status(200).json({
            fines: fines.map(toFineResponse)
        });
    } catch (error) {
        return next(error);
    }
}

async function recordFinePayment(req, res, next) {
    const fineId = parsePositiveId(req.params.fineId);

    if (fineId === null) {
        return res.status(400).json({
            message: "Fine ID must be a positive whole number."
        });
    }

    const idempotencyKey = req.get("Idempotency-Key");

    if (
        typeof idempotencyKey !== "string" ||
        !/^[\x21-\x7E]{1,128}$/.test(idempotencyKey)
    ) {
        return res.status(400).json({
            message: "A valid Idempotency-Key header of 1 to 128 visible ASCII characters is required."
        });
    }

    if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
        return res.status(400).json({
            message: "A payment amount is required."
        });
    }

    const amountPaise = parseAmountToPaise(req.body.amount);

    if (amountPaise === null) {
        return res.status(400).json({
            message: "amount must be a positive rupee amount with at most two decimal places."
        });
    }

    try {
        const result = await withTransaction(async (client) => {
            await client.query(
                "SELECT pg_advisory_xact_lock(hashtext($1))",
                [idempotencyKey]
            );

            const previous = await client.query(
                `SELECT id, fine_id, amount_paise, response_json
                 FROM fine_payments
                 WHERE idempotency_key = $1`,
                [idempotencyKey]
            );

            if (previous.rowCount > 0) {
                const payment = previous.rows[0];

                if (
                    Number(payment.fine_id) !== fineId ||
                    Number(payment.amount_paise) !== amountPaise
                ) {
                    return { error: "idempotency_key_conflict" };
                }

                if (!payment.response_json) {
                    throw new Error(
                        "Stored result for the idempotent fine payment is missing."
                    );
                }

                const storedBody =
                    typeof payment.response_json === "string"
                        ? JSON.parse(payment.response_json)
                        : payment.response_json;

                return { body: storedBody, replay: true };
            }

            await refreshOverdueFines(undefined, client);

            const fineResult = await client.query(
                `SELECT id, total_amount_paise, amount_paid_paise
                 FROM fines
                 WHERE id = $1
                 FOR UPDATE`,
                [fineId]
            );

            if (fineResult.rowCount === 0) {
                return { error: "fine_not_found" };
            }

            const fine = fineResult.rows[0];
            const totalPaise = Number(fine.total_amount_paise);
            const paidPaise = Number(fine.amount_paid_paise);
            const balancePaise = totalPaise - paidPaise;

            if (balancePaise <= 0) {
                return { error: "already_paid" };
            }

            if (amountPaise > balancePaise) {
                return { error: "amount_exceeds_balance" };
            }

            const paymentInsert = await client.query(
                `INSERT INTO fine_payments (
                    fine_id, amount_paise, idempotency_key
                 )
                 VALUES ($1, $2, $3)
                 RETURNING id, amount_paise, paid_at`,
                [fineId, amountPaise, idempotencyKey]
            );

            const payment = paymentInsert.rows[0];
            const newAmountPaid = paidPaise + amountPaise;
            const paymentStatus =
                newAmountPaid === totalPaise ? "Paid" : "Pending";

            const updateResult = await client.query(
                `UPDATE fines
                 SET amount_paid_paise = $1,
                     payment_status = $2,
                     updated_at = CURRENT_TIMESTAMP
                 WHERE id = $3`,
                [newAmountPaid, paymentStatus, fineId]
            );

            if (updateResult.rowCount !== 1) {
                throw new Error("Fine payment total could not be updated.");
            }

            const updatedFineResult = await client.query(
                `${FINE_COLUMNS} WHERE fine.id = $1`,
                [fineId]
            );

            const body = {
                message: "Fine payment recorded successfully.",
                payment: {
                    id: payment.id,
                    amount: Number(payment.amount_paise) / 100,
                    paid_at: payment.paid_at
                },
                fine: toFineResponse(updatedFineResult.rows[0])
            };

            await client.query(
                `UPDATE fine_payments
                 SET response_json = $1
                 WHERE id = $2`,
                [JSON.stringify(body), payment.id]
            );

            return { body, replay: false };
        });

        if (result.error === "fine_not_found") {
            return res.status(404).json({
                message: "Fine record not found."
            });
        }

        if (result.error === "idempotency_key_conflict") {
            return res.status(409).json({
                message: "This Idempotency-Key was already used with different payment details."
            });
        }

        if (result.error === "already_paid") {
            return res.status(409).json({
                message: "This fine has already been paid in full."
            });
        }

        if (result.error === "amount_exceeds_balance") {
            return res.status(409).json({
                message: "Payment cannot exceed the outstanding balance."
            });
        }

        return res.status(201).json(result.body);
    } catch (error) {
        return next(error);
    }
}

async function listFinePayments(req, res, next) {
    const fineId = parsePositiveId(req.params.fineId);

    if (fineId === null) {
        return res.status(400).json({
            message: "Fine ID must be a positive whole number."
        });
    }

    try {
        const fine = await query(
            "SELECT id FROM fines WHERE id = $1",
            [fineId]
        );

        if (fine.rowCount === 0) {
            return res.status(404).json({
                message: "Fine record not found."
            });
        }

        const result = await query(
            `SELECT id, amount_paise, paid_at
             FROM fine_payments
             WHERE fine_id = $1
             ORDER BY id DESC`,
            [fineId]
        );

        const payments = result.rows.map((payment) => ({
            id: payment.id,
            amount: Number(payment.amount_paise) / 100,
            paid_at: payment.paid_at
        }));

        return res.status(200).json({ payments });
    } catch (error) {
        return next(error);
    }
}

module.exports = {
    listFines,
    recordFinePayment,
    listFinePayments
};
