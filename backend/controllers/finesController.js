const db = require("../database/connection").getDatabase();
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
    const paise = Number(`${match[1]}${(match[2] || "").padEnd(2, "0")}`);
    if (!Number.isSafeInteger(rupees) || !Number.isSafeInteger(paise) || paise <= 0) {
        return null;
    }
    return paise;
}

const listFinesTransaction = db.transaction((term) => {
    refreshOverdueFines();

    let query = FINE_COLUMNS;
    const parameters = [];
    if (term) {
        query += `
            WHERE student.name LIKE ? COLLATE NOCASE
               OR student.usn LIKE ? COLLATE NOCASE
               OR book.title LIKE ? COLLATE NOCASE
        `;
        parameters.push(term, term, term);
    }
    query += " ORDER BY issue.due_date ASC, fine.id ASC";

    return db.prepare(query).all(...parameters);
}).immediate;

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
        total_fine: fine.total_amount_paise / 100,
        amount_paid: fine.amount_paid_paise / 100,
        balance: fine.balance_paise / 100,
        payment_status: fine.payment_status
    };
}

function listFines(req, res, next) {
    const search = req.query.search;
    if (search !== undefined && typeof search !== "string") {
        return res.status(400).json({ message: "search must be a single text value." });
    }

    const term = search ? `%${search.trim()}%` : "";
    try {
        const fines = listFinesTransaction(term).map(toFineResponse);
        return res.status(200).json({ fines });
    } catch (error) {
        return next(error);
    }
}

const recordFinePaymentTransaction = db.transaction((fineId, amountPaise, idempotencyKey) => {
    const previousPayment = db
        .prepare(
            `SELECT id, fine_id, amount_paise, response_json
             FROM fine_payments
             WHERE idempotency_key = ?`
        )
        .get(idempotencyKey);

    if (previousPayment) {
        if (previousPayment.fine_id !== fineId || previousPayment.amount_paise !== amountPaise) {
            return { error: "idempotency_key_conflict" };
        }
        if (!previousPayment.response_json) {
            throw new Error("Stored result for the idempotent fine payment is missing.");
        }
        return { body: JSON.parse(previousPayment.response_json) };
    }

    refreshOverdueFines();

    const fine = db
        .prepare(
            `SELECT id, total_amount_paise, amount_paid_paise
             FROM fines
             WHERE id = ?`
        )
        .get(fineId);
    if (!fine) {
        return { error: "fine_not_found" };
    }

    const balancePaise = fine.total_amount_paise - fine.amount_paid_paise;
    if (balancePaise <= 0) {
        return { error: "already_paid" };
    }
    if (amountPaise > balancePaise) {
        return { error: "amount_exceeds_balance" };
    }

    const paymentResult = db
        .prepare(
            `INSERT INTO fine_payments (fine_id, amount_paise, idempotency_key)
             VALUES (?, ?, ?)`
        )
        .run(fineId, amountPaise, idempotencyKey);
    const amountPaidPaise = fine.amount_paid_paise + amountPaise;
    const paymentStatus = amountPaidPaise === fine.total_amount_paise ? "Paid" : "Pending";
    const updateResult = db
        .prepare(
            `UPDATE fines
             SET amount_paid_paise = ?, payment_status = ?, updated_at = CURRENT_TIMESTAMP
             WHERE id = ?`
        )
        .run(amountPaidPaise, paymentStatus, fineId);
    if (updateResult.changes !== 1) {
        throw new Error("Fine payment total could not be updated.");
    }

    const payment = db
        .prepare("SELECT id, amount_paise, paid_at FROM fine_payments WHERE id = ?")
        .get(paymentResult.lastInsertRowid);
    const updatedFine = db.prepare(`${FINE_COLUMNS} WHERE fine.id = ?`).get(fineId);
    const body = {
        message: "Fine payment recorded successfully.",
        payment: {
            id: payment.id,
            amount: payment.amount_paise / 100,
            paid_at: payment.paid_at
        },
        fine: toFineResponse(updatedFine)
    };

    const storedResponse = db
        .prepare(
            `UPDATE fine_payments
             SET response_json = ?
             WHERE id = ?`
        )
        .run(JSON.stringify(body), payment.id);
    if (storedResponse.changes !== 1) {
        throw new Error("Fine payment idempotency result could not be stored.");
    }

    return { body };
}).immediate;

function recordFinePayment(req, res, next) {
    const fineId = parsePositiveId(req.params.fineId);
    if (fineId === null) {
        return res.status(400).json({ message: "Fine ID must be a positive whole number." });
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
        return res.status(400).json({ message: "A payment amount is required." });
    }

    const amountPaise = parseAmountToPaise(req.body.amount);
    if (amountPaise === null) {
        return res.status(400).json({
            message: "amount must be a positive rupee amount with at most two decimal places."
        });
    }

    try {
        const result = recordFinePaymentTransaction(fineId, amountPaise, idempotencyKey);
        if (result.error === "fine_not_found") {
            return res.status(404).json({ message: "Fine record not found." });
        }
        if (result.error === "idempotency_key_conflict") {
            return res.status(409).json({
                message: "This Idempotency-Key was already used with different payment details."
            });
        }
        if (result.error === "already_paid") {
            return res.status(409).json({ message: "This fine has already been paid in full." });
        }
        if (result.error === "amount_exceeds_balance") {
            return res.status(409).json({ message: "Payment cannot exceed the outstanding balance." });
        }

        return res.status(201).json(result.body);
    } catch (error) {
        return next(error);
    }
}

function listFinePayments(req, res, next) {
    const fineId = parsePositiveId(req.params.fineId);
    if (fineId === null) {
        return res.status(400).json({ message: "Fine ID must be a positive whole number." });
    }

    try {
        const fine = db.prepare("SELECT id FROM fines WHERE id = ?").get(fineId);
        if (!fine) {
            return res.status(404).json({ message: "Fine record not found." });
        }

        const payments = db
            .prepare(
                `SELECT id, amount_paise, paid_at
                 FROM fine_payments
                 WHERE fine_id = ?
                 ORDER BY id DESC`
            )
            .all(fineId)
            .map((payment) => ({
                id: payment.id,
                amount: payment.amount_paise / 100,
                paid_at: payment.paid_at
            }));

        return res.status(200).json({ payments });
    } catch (error) {
        return next(error);
    }
}

module.exports = { listFines, recordFinePayment, listFinePayments };
