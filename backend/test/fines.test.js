const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createTestContext } = require("../testSupport/testContext");

const context = createTestContext();

test("fines use due-date boundaries, maintain payment balances/history, and reject excess or full duplicate payments", async () => {
    context.resetDatabase();

    const studentResponse = await context.request("POST", "/api/students", {
        body: {
            usn: "FINE-100",
            name: "Fine Test Student",
            email: "fine@example.test",
            phone: "1234567890",
            department: "Testing"
        }
    });
    const studentId = studentResponse.body.student.id;

    const overdueBookResponse = await context.request("POST", "/api/books", {
        body: {
            isbn: "ISBN-FINE-OVERDUE",
            title: "Overdue Test Book",
            author: "Test Author",
            category: "Testing",
            total_copies: 1
        }
    });
    const overdueBookId = overdueBookResponse.body.book.id;
    const overdueIssueResponse = await context.request("POST", "/api/issues", {
        body: { student_id: studentId, book_id: overdueBookId }
    });
    const overdueIssueId = overdueIssueResponse.body.issue.id;
    const dueDate = context.dateOffset(-2);
    context.db
        .prepare("UPDATE book_issues SET due_date = ? WHERE id = ?")
        .run(dueDate, overdueIssueId);

    const finesResponse = await context.request("GET", "/api/fines");
    assert.equal(finesResponse.status, 200);
    assert.equal(finesResponse.body.fines.length, 1);
    const fine = finesResponse.body.fines[0];
    assert.equal(fine.issue_id, overdueIssueId);
    assert.equal(fine.due_date, dueDate);
    assert.equal(fine.return_date, null);
    assert.equal(fine.overdue_days, 2);
    assert.equal(fine.total_fine, 10);
    assert.equal(fine.amount_paid, 0);
    assert.equal(fine.balance, 10);
    assert.equal(fine.payment_status, "Pending");

    for (const searchTerm of ["Fine Test Student", "FINE-100", "Overdue Test Book"]) {
        const search = await context.request(
            "GET",
            `/api/fines?search=${encodeURIComponent(searchTerm)}`
        );
        assert.equal(search.status, 200);
        assert.deepEqual(search.body.fines.map((row) => row.id), [fine.id]);
    }

    const invalidAmount = await context.request("POST", `/api/fines/${fine.id}/payments`, {
        idempotencyKey: "invalid-amount",
        body: { amount: "1.001" }
    });
    assert.equal(invalidAmount.status, 400);
    const zeroAmount = await context.request("POST", `/api/fines/${fine.id}/payments`, {
        idempotencyKey: "zero-amount",
        body: { amount: "0" }
    });
    assert.equal(zeroAmount.status, 400);
    const missingKey = await context.request("POST", `/api/fines/${fine.id}/payments`, {
        body: { amount: "1" }
    });
    assert.equal(missingKey.status, 400);
    const invalidKey = await context.request("POST", `/api/fines/${fine.id}/payments`, {
        idempotencyKey: "invalid key with spaces",
        body: { amount: "1" }
    });
    assert.equal(invalidKey.status, 400);

    const excessive = await context.request("POST", `/api/fines/${fine.id}/payments`, {
        idempotencyKey: "excessive",
        body: { amount: "10.01" }
    });
    assert.equal(excessive.status, 409);
    assert.equal(
        context.db.prepare("SELECT COUNT(*) AS count FROM fine_payments WHERE fine_id = ?").get(fine.id)
            .count,
        0
    );

    const partial = await context.request("POST", `/api/fines/${fine.id}/payments`, {
        idempotencyKey: "fine-partial-1",
        body: { amount: "4.25" }
    });
    assert.equal(partial.status, 201);
    assert.equal(partial.body.fine.amount_paid, 4.25);
    assert.equal(partial.body.fine.balance, 5.75);
    assert.equal(partial.body.fine.payment_status, "Pending");

    const replay = await context.request("POST", `/api/fines/${fine.id}/payments`, {
        idempotencyKey: "fine-partial-1",
        body: { amount: "4.25" }
    });
    assert.equal(replay.status, 201);
    assert.deepEqual(replay.body, partial.body);
    assert.equal(
        context.db.prepare("SELECT COUNT(*) AS count FROM fine_payments WHERE fine_id = ?").get(fine.id)
            .count,
        1
    );

    const concurrentKey = "fine-concurrent-1";
    const concurrentAttempts = await Promise.all(
        Array.from({ length: 10 }, () =>
            context.request("POST", `/api/fines/${fine.id}/payments`, {
                idempotencyKey: concurrentKey,
                body: { amount: "1.25" }
            })
        )
    );
    assert.ok(concurrentAttempts.every((response) => response.status === 201));
    assert.ok(
        concurrentAttempts.every(
            (response) => JSON.stringify(response.body) === JSON.stringify(concurrentAttempts[0].body)
        )
    );
    assert.equal(
        context.db.prepare("SELECT COUNT(*) AS count FROM fine_payments WHERE fine_id = ?").get(fine.id)
            .count,
        2
    );
    assert.equal(concurrentAttempts[0].body.fine.amount_paid, 5.5);
    assert.equal(concurrentAttempts[0].body.fine.balance, 4.5);

    const conflictingKeyReuse = await context.request(
        "POST",
        `/api/fines/${fine.id}/payments`,
        {
            idempotencyKey: "fine-partial-1",
            body: { amount: "4.24" }
        }
    );
    assert.equal(conflictingKeyReuse.status, 409);
    const conflictingFineReuse = await context.request(
        "POST",
        "/api/fines/99999/payments",
        {
            idempotencyKey: "fine-partial-1",
            body: { amount: "4.25" }
        }
    );
    assert.equal(conflictingFineReuse.status, 409);

    const remainingOverpayment = await context.request(
        "POST",
        `/api/fines/${fine.id}/payments`,
        { idempotencyKey: "remaining-overpayment", body: { amount: "4.51" } }
    );
    assert.equal(remainingOverpayment.status, 409);
    assert.equal(
        context.db.prepare("SELECT COUNT(*) AS count FROM fine_payments WHERE fine_id = ?").get(fine.id)
            .count,
        2
    );

    const finalPayment = await context.request("POST", `/api/fines/${fine.id}/payments`, {
        idempotencyKey: "fine-full-1",
        body: { amount: "4.50" }
    });
    assert.equal(finalPayment.status, 201);
    assert.equal(finalPayment.body.fine.amount_paid, 10);
    assert.equal(finalPayment.body.fine.balance, 0);
    assert.equal(finalPayment.body.fine.payment_status, "Paid");

    const lateReplay = await context.request("POST", `/api/fines/${fine.id}/payments`, {
        idempotencyKey: "fine-partial-1",
        body: { amount: "4.25" }
    });
    assert.equal(lateReplay.status, 201);
    assert.deepEqual(lateReplay.body, partial.body);

    const duplicateFullPayment = await context.request(
        "POST",
        `/api/fines/${fine.id}/payments`,
        { idempotencyKey: "fine-after-paid", body: { amount: "0.01" } }
    );
    assert.equal(duplicateFullPayment.status, 409);

    const history = await context.request("GET", `/api/fines/${fine.id}/payments`);
    assert.equal(history.status, 200);
    assert.deepEqual(
        history.body.payments.map((payment) => payment.amount),
        [4.5, 1.25, 4.25]
    );
    const keyIndex = context.db
        .pragma("index_list(fine_payments)")
        .find((index) => index.name === "idx_fine_payments_idempotency_key");
    assert.equal(keyIndex.unique, 1);

    const returnedOverdue = await context.request(
        "POST",
        `/api/issues/${overdueIssueId}/return`
    );
    assert.equal(returnedOverdue.status, 200);
    const refreshedReturnedFine = await context.request("GET", "/api/fines");
    const returnedFine = refreshedReturnedFine.body.fines.find((row) => row.id === fine.id);
    assert.equal(returnedFine.return_date, context.dateOffset(0));
    assert.equal(returnedFine.overdue_days, 2);
    assert.equal(returnedFine.total_fine, 10);
    assert.equal(returnedFine.payment_status, "Paid");

    const onTimeBookResponse = await context.request("POST", "/api/books", {
        body: {
            isbn: "ISBN-FINE-ONTIME",
            title: "On-Time Test Book",
            author: "Test Author",
            category: "Testing",
            total_copies: 1
        }
    });
    const onTimeIssueResponse = await context.request("POST", "/api/issues", {
        body: {
            student_id: studentId,
            book_id: onTimeBookResponse.body.book.id
        }
    });
    const onTimeIssueId = onTimeIssueResponse.body.issue.id;
    context.db
        .prepare("UPDATE book_issues SET due_date = date('now') WHERE id = ?")
        .run(onTimeIssueId);
    const onTimeReturn = await context.request(
        "POST",
        `/api/issues/${onTimeIssueId}/return`
    );
    assert.equal(onTimeReturn.status, 200);

    const finalFines = await context.request("GET", "/api/fines");
    assert.equal(finalFines.body.fines.length, 1);
    assert.equal(
        context.db.prepare("SELECT COUNT(*) AS count FROM fines WHERE issue_id = ?").get(onTimeIssueId)
            .count,
        0
    );
});
