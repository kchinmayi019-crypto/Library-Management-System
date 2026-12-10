const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createTestContext } = require("../testSupport/testContext");

const context = createTestContext();

test("issue and return validate IDs, preserve foreign keys, and update availability once", async () => {
    context.resetDatabase();

    const studentResponse = await context.request("POST", "/api/students", {
        body: {
            usn: "CIRC-100",
            name: "Circulation Student",
            email: "circulation@example.test",
            phone: "1234567890",
            department: "Library Science"
        }
    });
    const bookResponse = await context.request("POST", "/api/books", {
        body: {
            isbn: "ISBN-CIRC-100",
            title: "Circulation Book",
            author: "Test Author",
            category: "Testing",
            publisher: "",
            total_copies: 2
        }
    });
    assert.equal(studentResponse.status, 201);
    assert.equal(bookResponse.status, 201);
    const studentId = studentResponse.body.student.id;
    const bookId = bookResponse.body.book.id;

    const invalidId = await context.request("POST", "/api/issues", {
        body: { student_id: 0, book_id: bookId }
    });
    assert.equal(invalidId.status, 400);
    const missingStudent = await context.request("POST", "/api/issues", {
        body: { student_id: 99999, book_id: bookId }
    });
    assert.equal(missingStudent.status, 404);
    const missingBook = await context.request("POST", "/api/issues", {
        body: { student_id: studentId, book_id: 99999 }
    });
    assert.equal(missingBook.status, 404);
    assert.equal(
        context.db.prepare("SELECT available_copies FROM books WHERE id = ?").get(bookId)
            .available_copies,
        2
    );

    const issued = await context.request("POST", "/api/issues", {
        body: { student_id: studentId, book_id: bookId }
    });
    assert.equal(issued.status, 201);
    const issue = issued.body.issue;
    const expectedDates = context.db
        .prepare("SELECT date('now') AS issue_date, date('now', '+14 days') AS due_date")
        .get();
    assert.equal(issue.issue_date, expectedDates.issue_date);
    assert.equal(issue.due_date, expectedDates.due_date);
    assert.equal(
        context.db.prepare("SELECT available_copies FROM books WHERE id = ?").get(bookId)
            .available_copies,
        1
    );

    for (const searchTerm of ["CIRC-100", "Circulation Student", "ISBN-CIRC-100", "Circulation Book"]) {
        const search = await context.request(
            "GET",
            `/api/issues?search=${encodeURIComponent(searchTerm)}&status=issued`
        );
        assert.equal(search.status, 200);
        assert.deepEqual(search.body.issues.map((row) => row.id), [issue.id]);
    }

    const badReturnId = await context.request("POST", "/api/issues/not-an-id/return");
    assert.equal(badReturnId.status, 400);
    const missingReturn = await context.request("POST", "/api/issues/99999/return");
    assert.equal(missingReturn.status, 404);

    const returned = await context.request("POST", `/api/issues/${issue.id}/return`);
    assert.equal(returned.status, 200);
    assert.equal(returned.body.issue.status, "returned");
    assert.equal(returned.body.issue.return_date, expectedDates.issue_date);
    assert.equal(
        context.db.prepare("SELECT available_copies FROM books WHERE id = ?").get(bookId)
            .available_copies,
        2
    );

    const duplicateReturn = await context.request("POST", `/api/issues/${issue.id}/return`);
    assert.equal(duplicateReturn.status, 409);
    assert.equal(
        context.db.prepare("SELECT available_copies FROM books WHERE id = ?").get(bookId)
            .available_copies,
        2
    );

    const returnedSearch = await context.request("GET", "/api/issues?status=returned");
    assert.equal(returnedSearch.body.issues.length, 1);
    const activeSearch = await context.request("GET", "/api/issues?status=issued");
    assert.equal(activeSearch.body.issues.length, 0);

    const foreignKeys = context.db.pragma("foreign_key_list(book_issues)");
    assert.deepEqual(
        foreignKeys.map(({ table, from, to, on_delete }) => [table, from, to, on_delete]).sort(),
        [
            ["books", "book_id", "id", "RESTRICT"],
            ["students", "student_id", "id", "RESTRICT"]
        ]
    );
    assert.equal(context.db.pragma("foreign_key_check").length, 0);
});
