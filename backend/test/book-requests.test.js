const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const Database = require("better-sqlite3");
const jwt = require("jsonwebtoken");
const { createTestContext } = require("../testSupport/testContext");
const { CURRENT_SCHEMA_VERSION } = require("../database/schemaVersion");

const context = createTestContext();
const adminToken = jwt.sign(
    { sub: "1", role: "admin" },
    process.env.JWT_SECRET,
    { algorithm: "HS256", expiresIn: "1h" }
);

function studentToken(studentId) {
    return jwt.sign(
        { sub: String(studentId), role: "student" },
        process.env.JWT_SECRET,
        { algorithm: "HS256", expiresIn: "1h" }
    );
}

function insertStudent(usn, name) {
    return context.db
        .prepare(
            `INSERT INTO students (usn, name, email, phone, department)
             VALUES (?, ?, ?, ?, ?)`
        )
        .run(usn, name, `${usn.toLowerCase()}@example.test`, "1234567890", "Library Studies")
        .lastInsertRowid;
}

function insertBook(isbn, title, author, category, copies) {
    return context.db
        .prepare(
            `INSERT INTO books
                (isbn, title, author, category, total_copies, available_copies)
             VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(isbn, title, author, category, copies, copies)
        .lastInsertRowid;
}

test("book request migration upgrades version 3 additively and is rerunnable", async () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), "library-book-requests-migration-"));
    const databasePath = path.join(tempDir, "library-v3.test.db");
    const lock = require("../database/maintenanceLock").acquireDatabaseLock(
        databasePath,
        "test-book-requests-migration"
    );
    const database = new Database(databasePath);

    try {
        database.pragma("foreign_keys = ON");
        require("../database/migrations/001-current-schema").up(database);
        require("../database/migrations/002-fix-books-inventory-trigger").up(database);
        require("../database/migrations/003-student-auth").up(database);
        const studentId = database
            .prepare(
                `INSERT INTO students (usn, name, email, phone, department)
                 VALUES (?, ?, ?, ?, ?)`
            )
            .run("V3-STUDENT", "Version Three Student", "v3@example.test", "1234567890", "Testing")
            .lastInsertRowid;
        const bookId = database
            .prepare(
                `INSERT INTO books
                    (isbn, title, author, category, total_copies, available_copies)
                 VALUES (?, ?, ?, ?, 1, 1)`
            )
            .run("V3-BOOK", "Version Three Book", "Test Author", "Testing")
            .lastInsertRowid;
        database.pragma("user_version = 3");
        Object.defineProperties(database, {
            databasePath: { value: databasePath },
            databaseFileExisted: { value: false }
        });

        const { migrateDatabase } = require("../database/migrate");
        const result = await migrateDatabase(database, lock);
        assert.deepEqual(result, {
            currentVersion: CURRENT_SCHEMA_VERSION,
            appliedMigrations: ["004-book-requests"]
        });
        assert.deepEqual(
            database.prepare("SELECT id, usn, name FROM students WHERE id = ?").get(studentId),
            { id: studentId, usn: "V3-STUDENT", name: "Version Three Student" }
        );
        assert.deepEqual(
            database.prepare("SELECT id, title, available_copies FROM books WHERE id = ?").get(bookId),
            { id: bookId, title: "Version Three Book", available_copies: 1 }
        );
        assert.deepEqual(await migrateDatabase(database, lock), {
            currentVersion: CURRENT_SCHEMA_VERSION,
            appliedMigrations: []
        });
    } finally {
        database.close();
        lock.release();
        rmSync(tempDir, { recursive: true, force: true });
    }
});

test("students can search available books and create only their own requests", async () => {
    context.resetDatabase();
    const studentA = insertStudent("REQUEST-STUDENT-A", "Student A");
    const studentB = insertStudent("REQUEST-STUDENT-B", "Student B");
    const sharedBook = insertBook(
        "REQUEST-BOOK-SHARED",
        "The Shared Collection",
        "A. Writer",
        "History",
        2
    );
    const hiddenBook = insertBook(
        "REQUEST-BOOK-HIDDEN",
        "Unavailable Collection",
        "B. Writer",
        "Science",
        1
    );
    context.db
        .prepare(
            `INSERT INTO book_issues (student_id, book_id, issue_date, due_date)
             VALUES (?, ?, date('now'), date('now', '+14 days'))`
        )
        .run(studentA, hiddenBook);

    const tokenA = studentToken(studentA);
    const tokenB = studentToken(studentB);

    const catalogue = await context.request("GET", "/api/student/catalog", { token: tokenA });
    assert.equal(catalogue.status, 200);
    assert.ok(catalogue.body.books.some((book) => book.id === sharedBook));
    assert.equal(catalogue.body.books.some((book) => book.id === hiddenBook), false);

    const titleSearch = await context.request(
        "GET",
        "/api/student/catalog?search=Shared%20Collection",
        { token: tokenA }
    );
    assert.deepEqual(titleSearch.body.books.map((book) => book.id), [sharedBook]);
    const categorySearch = await context.request(
        "GET",
        "/api/student/catalog?search=History",
        { token: tokenA }
    );
    assert.deepEqual(categorySearch.body.books.map((book) => book.id), [sharedBook]);
    const authorSearch = await context.request(
        "GET",
        "/api/student/catalog?search=A.%20Writer",
        { token: tokenA }
    );
    assert.deepEqual(authorSearch.body.books.map((book) => book.id), [sharedBook]);
    const invalidSearch = await context.request(
        "GET",
        `/api/student/catalog?search=${"x".repeat(101)}`,
        { token: tokenA }
    );
    assert.equal(invalidSearch.status, 400);
    const invalidRequest = await context.request("POST", "/api/student/requests", {
        token: tokenA,
        body: { book_id: "not-an-id" }
    });
    assert.equal(invalidRequest.status, 400);
    const missingBook = await context.request("POST", "/api/student/requests", {
        token: tokenA,
        body: { book_id: 999999 }
    });
    assert.equal(missingBook.status, 404);

    const created = await context.request("POST", "/api/student/requests", {
        token: tokenA,
        body: { book_id: sharedBook, student_id: studentB }
    });
    assert.equal(created.status, 201);
    const storedOwner = context.db
        .prepare("SELECT student_id, book_id, status FROM book_requests WHERE id = ?")
        .get(created.body.request.id);
    assert.deepEqual(storedOwner, {
        student_id: studentA,
        book_id: sharedBook,
        status: "Pending"
    });

    const duplicate = await context.request("POST", "/api/student/requests", {
        token: tokenA,
        body: { book_id: sharedBook }
    });
    assert.equal(duplicate.status, 409);

    const otherStudentRequest = await context.request("POST", "/api/student/requests", {
        token: tokenB,
        body: { book_id: sharedBook }
    });
    assert.equal(otherStudentRequest.status, 201);

    const refreshedOwnRequests = await context.request(
        "GET",
        `/api/student/requests?student_id=${studentB}`,
        { token: tokenA }
    );
    assert.deepEqual(refreshedOwnRequests.body.requests.map((request) => request.id), [
        created.body.request.id
    ]);

    const ownRequests = await context.request("GET", "/api/student/requests", { token: tokenA });
    assert.equal(ownRequests.status, 200);
    assert.deepEqual(ownRequests.body.requests.map((request) => request.id), [
        created.body.request.id
    ]);

    const studentCannotListAdminRequests = await context.request(
        "GET",
        "/api/book-requests",
        { token: tokenA }
    );
    const adminCannotReadStudentCatalog = await context.request(
        "GET",
        "/api/student/catalog",
        { token: adminToken }
    );
    assert.equal(studentCannotListAdminRequests.status, 403);
    assert.equal(adminCannotReadStudentCatalog.status, 403);
});

test("admins process pending requests once and approvals never issue a book", async () => {
    context.resetDatabase();
    const studentId = insertStudent("REQUEST-ADMIN-STUDENT", "Request Student");
    const availableBook = insertBook(
        "REQUEST-ADMIN-AVAILABLE",
        "Available Request Book",
        "C. Writer",
        "Literature",
        2
    );
    const unavailableLaterBook = insertBook(
        "REQUEST-ADMIN-LATER",
        "Later Unavailable Book",
        "D. Writer",
        "Literature",
        1
    );
    const token = studentToken(studentId);

    const approvalRequest = await context.request("POST", "/api/student/requests", {
        token,
        body: { book_id: availableBook }
    });
    const rejectionRequest = await context.request("POST", "/api/student/requests", {
        token,
        body: { book_id: unavailableLaterBook }
    });
    assert.equal(approvalRequest.status, 201);
    assert.equal(rejectionRequest.status, 201);

    const adminList = await context.request("GET", "/api/book-requests", {
        token: adminToken
    });
    assert.equal(adminList.status, 200);
    const listedApproval = adminList.body.requests.find(
        (request) => request.id === approvalRequest.body.request.id
    );
    assert.equal(listedApproval.student_name, "Request Student");
    assert.equal(listedApproval.student_usn, "REQUEST-ADMIN-STUDENT");
    assert.equal(listedApproval.book_title, "Available Request Book");
    assert.equal(listedApproval.status, "Pending");
    assert.equal(typeof listedApproval.request_date, "string");

    const approved = await context.request(
        "PUT",
        `/api/book-requests/${approvalRequest.body.request.id}`,
        { token: adminToken, body: { status: "Approved" } }
    );
    assert.equal(approved.status, 200);
    assert.equal(approved.body.request.status, "Approved");
    assert.equal(
        context.db.prepare("SELECT COUNT(*) AS count FROM book_issues").get().count,
        0
    );
    assert.equal(
        context.db.prepare("SELECT available_copies FROM books WHERE id = ?").get(availableBook)
            .available_copies,
        2
    );

    const repeatedApproval = await context.request(
        "PUT",
        `/api/book-requests/${approvalRequest.body.request.id}`,
        { token: adminToken, body: { status: "Approved" } }
    );
    assert.equal(repeatedApproval.status, 409);

    const rejected = await context.request(
        "PUT",
        `/api/book-requests/${rejectionRequest.body.request.id}`,
        { token: adminToken, body: { status: "Rejected" } }
    );
    assert.equal(rejected.status, 200);
    assert.equal(rejected.body.request.status, "Rejected");
    const repeatedRejection = await context.request(
        "PUT",
        `/api/book-requests/${rejectionRequest.body.request.id}`,
        { token: adminToken, body: { status: "Rejected" } }
    );
    assert.equal(repeatedRejection.status, 409);

    const pendingUnavailable = await context.request("POST", "/api/student/requests", {
        token,
        body: { book_id: unavailableLaterBook }
    });
    assert.equal(pendingUnavailable.status, 201);
    const existingIssue = await context.request("POST", "/api/issues", {
        token: adminToken,
        body: { student_id: studentId, book_id: unavailableLaterBook }
    });
    assert.equal(existingIssue.status, 201);
    const unavailableApproval = await context.request(
        "PUT",
        `/api/book-requests/${pendingUnavailable.body.request.id}`,
        { token: adminToken, body: { status: "Approved" } }
    );
    assert.equal(unavailableApproval.status, 409);
    assert.match(unavailableApproval.body.message, /no longer available/i);
    assert.equal(
        context.db
            .prepare("SELECT status FROM book_requests WHERE id = ?")
            .get(pendingUnavailable.body.request.id).status,
        "Pending"
    );

    const unavailableCatalogueBook = await context.request(
        "GET",
        `/api/student/catalog?search=${encodeURIComponent("Later Unavailable Book")}`,
        { token }
    );
    assert.deepEqual(unavailableCatalogueBook.body.books, []);
    const unavailableNewRequest = await context.request("POST", "/api/student/requests", {
        token,
        body: { book_id: unavailableLaterBook }
    });
    assert.equal(unavailableNewRequest.status, 409);

    const invalidStatus = await context.request(
        "PUT",
        `/api/book-requests/${pendingUnavailable.body.request.id}`,
        { token: adminToken, body: { status: "Pending" } }
    );
    assert.equal(invalidStatus.status, 400);

    const studentCannotProcess = await context.request(
        "PUT",
        `/api/book-requests/${pendingUnavailable.body.request.id}`,
        { token, body: { status: "Rejected" } }
    );
    assert.equal(studentCannotProcess.status, 403);

    const raceBook = insertBook(
        "REQUEST-ADMIN-RACE",
        "Decision Race Book",
        "F. Writer",
        "Testing",
        1
    );
    const raceRequest = await context.request("POST", "/api/student/requests", {
        token,
        body: { book_id: raceBook }
    });
    const concurrentDecisions = await Promise.all([
        context.request("PUT", `/api/book-requests/${raceRequest.body.request.id}`, {
            token: adminToken,
            body: { status: "Approved" }
        }),
        context.request("PUT", `/api/book-requests/${raceRequest.body.request.id}`, {
            token: adminToken,
            body: { status: "Rejected" }
        })
    ]);
    assert.deepEqual(
        concurrentDecisions.map((response) => response.status).sort(),
        [200, 409]
    );
    assert.ok(
        ["Approved", "Rejected"].includes(
            context.db
                .prepare("SELECT status FROM book_requests WHERE id = ?")
                .get(raceRequest.body.request.id).status
        )
    );
});

test("concurrent duplicate submissions create only one pending request", async () => {
    context.resetDatabase();
    const studentId = insertStudent("REQUEST-RACE-STUDENT", "Race Student");
    const bookId = insertBook(
        "REQUEST-RACE-BOOK",
        "Race Condition Book",
        "E. Writer",
        "Testing",
        1
    );
    const token = studentToken(studentId);

    const results = await Promise.all([
        context.request("POST", "/api/student/requests", {
            token,
            body: { book_id: bookId }
        }),
        context.request("POST", "/api/student/requests", {
            token,
            body: { book_id: bookId }
        })
    ]);
    assert.deepEqual(
        results.map((result) => result.status).sort(),
        [201, 409]
    );
    assert.equal(
        context.db
            .prepare(
                "SELECT COUNT(*) AS count FROM book_requests WHERE student_id = ? AND book_id = ? AND status = 'Pending'"
            )
            .get(studentId, bookId).count,
        1
    );
});
