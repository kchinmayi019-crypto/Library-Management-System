const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createTestContext } = require("../testSupport/testContext");

const context = createTestContext();

function bookInput(isbn, overrides = {}) {
    return {
        isbn,
        title: `Title ${isbn}`,
        author: "Test Author",
        category: "Testing",
        publisher: "Test Publisher",
        total_copies: 3,
        ...overrides
    };
}

function studentInput(usn, overrides = {}) {
    return {
        usn,
        name: `Student ${usn}`,
        email: `${usn.toLowerCase()}@example.test`,
        phone: "1234567890",
        department: "Computer Science",
        ...overrides
    };
}

test("Books support CRUD, search, duplicate protection, and input validation", async () => {
    context.resetDatabase();

    const invalid = await context.request("POST", "/api/books", {
        body: bookInput("BOOK-INVALID", { total_copies: -1 })
    });
    assert.equal(invalid.status, 400);

    const missingTitle = await context.request("POST", "/api/books", {
        body: { ...bookInput("BOOK-MISSING"), title: " " }
    });
    assert.equal(missingTitle.status, 400);

    const createdResponse = await context.request("POST", "/api/books", {
        body: bookInput("ISBN-BOOK-1", {
            title: "The Green Library",
            author: "A. Writer",
            total_copies: 4
        })
    });
    assert.equal(createdResponse.status, 201);
    const created = createdResponse.body.book;
    assert.equal(created.available_copies, 4);

    const duplicate = await context.request("POST", "/api/books", {
        body: bookInput("isbn-book-1")
    });
    assert.equal(duplicate.status, 409);

    const list = await context.request("GET", "/api/books");
    assert.equal(list.status, 200);
    assert.equal(list.body.books.length, 1);
    assert.equal(list.body.books[0].id, created.id);

    for (const searchTerm of ["Green Library", "A. Writer", "ISBN-BOOK-1"]) {
        const search = await context.request(
            "GET",
            `/api/books?search=${encodeURIComponent(searchTerm)}`
        );
        assert.equal(search.status, 200);
        assert.deepEqual(search.body.books.map((book) => book.id), [created.id]);
    }

    const updatedResponse = await context.request("PUT", `/api/books/${created.id}`, {
        body: bookInput("ISBN-BOOK-1", {
            title: "Updated Library",
            author: "B. Writer",
            total_copies: 5
        })
    });
    assert.equal(updatedResponse.status, 200);
    assert.equal(updatedResponse.body.book.title, "Updated Library");
    assert.equal(updatedResponse.body.book.total_copies, 5);
    assert.equal(updatedResponse.body.book.available_copies, 5);

    const duplicateIsbnUpdate = await context.request("POST", "/api/books", {
        body: bookInput("ISBN-BOOK-2")
    });
    assert.equal(duplicateIsbnUpdate.status, 201);
    const duplicateIsbn = await context.request(
        "PUT",
        `/api/books/${duplicateIsbnUpdate.body.book.id}`,
        { body: bookInput("ISBN-BOOK-1") }
    );
    assert.equal(duplicateIsbn.status, 409);

    const invalidId = await context.request("PUT", "/api/books/0", {
        body: bookInput("ISBN-BOOK-1")
    });
    assert.equal(invalidId.status, 400);

    const deleted = await context.request("DELETE", `/api/books/${created.id}`);
    assert.equal(deleted.status, 200);
    const missing = await context.request("DELETE", `/api/books/${created.id}`);
    assert.equal(missing.status, 404);
});

test("Students support CRUD, search, duplicate-USN protection, validation, and history preservation", async () => {
    context.resetDatabase();

    const createdOneResponse = await context.request("POST", "/api/students", {
        body: studentInput("USN-100", { name: "Alex Student" })
    });
    const createdTwoResponse = await context.request("POST", "/api/students", {
        body: studentInput("USN-200", {
            name: "Morgan Student",
            department: "Physics"
        })
    });
    assert.equal(createdOneResponse.status, 201);
    assert.equal(createdTwoResponse.status, 201);
    const studentOne = createdOneResponse.body.student;
    const studentTwo = createdTwoResponse.body.student;

    const duplicate = await context.request("POST", "/api/students", {
        body: studentInput("usn-100")
    });
    assert.equal(duplicate.status, 409);

    const badEmail = await context.request("POST", "/api/students", {
        body: studentInput("USN-BAD-EMAIL", { email: "not-an-email" })
    });
    assert.equal(badEmail.status, 400);
    const badPhone = await context.request("POST", "/api/students", {
        body: studentInput("USN-BAD-PHONE", { phone: "123" })
    });
    assert.equal(badPhone.status, 400);

    const list = await context.request("GET", "/api/students");
    assert.equal(list.status, 200);
    assert.equal(list.body.students.length, 2);

    for (const searchTerm of ["USN-100", "Alex Student", "Computer Science"]) {
        const search = await context.request(
            "GET",
            `/api/students?search=${encodeURIComponent(searchTerm)}`
        );
        assert.deepEqual(search.body.students.map((student) => student.id), [studentOne.id]);
    }

    const updated = await context.request("PUT", `/api/students/${studentOne.id}`, {
        body: studentInput("USN-101", { name: "Alex Updated" })
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.student.name, "Alex Updated");

    const duplicateUpdate = await context.request("PUT", `/api/students/${studentOne.id}`, {
        body: studentInput("USN-200")
    });
    assert.equal(duplicateUpdate.status, 409);

    const bookResponse = await context.request("POST", "/api/books", {
        body: bookInput("ISBN-STUDENT-HISTORY", { total_copies: 1 })
    });
    const issueResponse = await context.request("POST", "/api/issues", {
        body: {
            student_id: studentOne.id,
            book_id: bookResponse.body.book.id
        }
    });
    assert.equal(issueResponse.status, 201);
    const returned = await context.request(
        "POST",
        `/api/issues/${issueResponse.body.issue.id}/return`
    );
    assert.equal(returned.status, 200);

    const blockedDelete = await context.request("DELETE", `/api/students/${studentOne.id}`);
    assert.equal(blockedDelete.status, 409);
    assert.equal(
        context.db
            .prepare("SELECT COUNT(*) AS count FROM book_issues WHERE student_id = ?")
            .get(studentOne.id).count,
        1
    );

    const deletedStudent = await context.request("DELETE", `/api/students/${studentTwo.id}`);
    assert.equal(deletedStudent.status, 200);
    const missingStudent = await context.request("GET", "/api/students?search=USN-200");
    assert.equal(missingStudent.body.students.length, 0);
});
