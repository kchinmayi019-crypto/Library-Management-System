const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createTestContext } = require("../testSupport/testContext");

const context = createTestContext();

test("dashboard statistics and reports return exact aggregates and honor date filters", async () => {
    context.resetDatabase();

    const firstStudentResponse = await context.request("POST", "/api/students", {
        body: {
            usn: "REPORT-100",
            name: "Report Student One",
            email: "report-one@example.test",
            phone: "1234567890",
            department: "Analytics"
        }
    });
    const secondStudentResponse = await context.request("POST", "/api/students", {
        body: {
            usn: "REPORT-200",
            name: "Report Student Two",
            email: "report-two@example.test",
            phone: "1234567891",
            department: "Analytics"
        }
    });
    const firstStudentId = firstStudentResponse.body.student.id;
    const secondStudentId = secondStudentResponse.body.student.id;

    const firstBookResponse = await context.request("POST", "/api/books", {
        body: {
            isbn: "ISBN-REPORT-100",
            title: "Most Borrowed Book",
            author: "Report Author",
            category: "Analytics",
            total_copies: 5
        }
    });
    const secondBookResponse = await context.request("POST", "/api/books", {
        body: {
            isbn: "ISBN-REPORT-200",
            title: "Other Borrowed Book",
            author: "Report Author",
            category: "Analytics",
            total_copies: 2
        }
    });
    const firstBookId = firstBookResponse.body.book.id;
    const secondBookId = secondBookResponse.body.book.id;

    const firstIssueResponse = await context.request("POST", "/api/issues", {
        body: { student_id: firstStudentId, book_id: firstBookId }
    });
    const secondIssueResponse = await context.request("POST", "/api/issues", {
        body: { student_id: secondStudentId, book_id: firstBookId }
    });
    const returnedIssueResponse = await context.request("POST", "/api/issues", {
        body: { student_id: firstStudentId, book_id: secondBookId }
    });
    const firstIssueId = firstIssueResponse.body.issue.id;
    const secondIssueId = secondIssueResponse.body.issue.id;
    const returnedIssueId = returnedIssueResponse.body.issue.id;

    const yesterday = context.dateOffset(-1);
    const tomorrow = context.dateOffset(1);
    const previousMonthDate = context.db
        .prepare("SELECT date('now', 'start of month', '-1 day') AS value")
        .get().value;
    context.db
        .prepare("UPDATE book_issues SET due_date = ? WHERE id = ?")
        .run(yesterday, firstIssueId);
    context.db
        .prepare(
            `UPDATE book_issues
             SET due_date = ?, issue_date = ?
             WHERE id = ?`
        )
        .run(tomorrow, previousMonthDate, returnedIssueId);
    context.db
        .prepare("UPDATE book_issues SET due_date = ? WHERE id = ?")
        .run(tomorrow, secondIssueId);

    const returned = await context.request(
        "POST",
        `/api/issues/${returnedIssueId}/return`
    );
    assert.equal(returned.status, 200);

    const summaryResponse = await context.request("GET", "/api/analytics/summary");
    assert.equal(summaryResponse.status, 200);
    assert.deepEqual(summaryResponse.body.summary, {
        total_books: 2,
        total_available_copies: 5,
        total_registered_students: 2,
        currently_issued_books: 2,
        returned_books: 1,
        overdue_books: 1,
        total_fines_collected: 0,
        pending_fine_amount: 5
    });
    assert.equal(summaryResponse.body.recent_activities.length, 4);

    const fine = (await context.request("GET", "/api/fines")).body.fines[0];
    assert.equal(fine.total_fine, 5);
    const payment = await context.request("POST", `/api/fines/${fine.id}/payments`, {
        idempotencyKey: "analytics-payment-1",
        body: { amount: "2" }
    });
    assert.equal(payment.status, 201);

    const refreshedSummary = await context.request("GET", "/api/analytics/summary");
    assert.equal(refreshedSummary.body.summary.total_fines_collected, 2);
    assert.equal(refreshedSummary.body.summary.pending_fine_amount, 3);

    const fullRangeQuery = new URLSearchParams({
        start_date: previousMonthDate,
        end_date: context.dateOffset(0)
    });
    const fullReports = await context.request(
        "GET",
        `/api/analytics/reports?${fullRangeQuery}`
    );
    assert.equal(fullReports.status, 200);
    assert.deepEqual(
        fullReports.body.most_borrowed_books.map((book) => [book.title, book.borrow_count]),
        [
            ["Most Borrowed Book", 2],
            ["Other Borrowed Book", 1]
        ]
    );
    assert.equal(fullReports.body.recent_issues.length, 3);
    assert.equal(fullReports.body.recent_returns.length, 1);
    assert.deepEqual(
        fullReports.body.students_with_pending_fines.map((student) => [
            student.usn,
            student.pending_fine_count,
            student.pending_amount
        ]),
        [["REPORT-100", 1, 3]]
    );
    assert.deepEqual(
        fullReports.body.monthly_borrowing.map((month) => month.borrow_count),
        [1, 2]
    );

    const currentMonthStart = context.db
        .prepare("SELECT date('now', 'start of month') AS value")
        .get().value;
    const currentMonthQuery = new URLSearchParams({
        start_date: currentMonthStart,
        end_date: context.dateOffset(0)
    });
    const currentMonthReports = await context.request(
        "GET",
        `/api/analytics/reports?${currentMonthQuery}`
    );
    assert.equal(currentMonthReports.body.recent_issues.length, 2);
    assert.deepEqual(
        currentMonthReports.body.most_borrowed_books.map((book) => book.borrow_count),
        [2]
    );
    assert.deepEqual(
        currentMonthReports.body.monthly_borrowing.map((month) => month.borrow_count),
        [2]
    );

    const previousMonthQuery = new URLSearchParams({
        start_date: previousMonthDate,
        end_date: previousMonthDate
    });
    const previousMonthReports = await context.request(
        "GET",
        `/api/analytics/reports?${previousMonthQuery}`
    );
    assert.equal(previousMonthReports.body.recent_issues.length, 1);
    assert.equal(previousMonthReports.body.recent_issues[0].id, returnedIssueId);

    for (const invalidRange of [
        "start_date=2026-02-30&end_date=2026-03-01",
        "start_date=2026-03-02&end_date=2026-03-01",
        "start_date=2026-03-01",
        "start_date=2026-03-01&start_date=2026-03-02&end_date=2026-03-03"
    ]) {
        const response = await context.request(
            "GET",
            `/api/analytics/reports?${invalidRange}`
        );
        assert.equal(response.status, 400, invalidRange);
    }

    assert.equal(context.db.pragma("foreign_key_check").length, 0);
});
