const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const bcrypt = require("bcryptjs");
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

function studentInput(usn, name) {
    return {
        usn,
        name,
        email: `${usn.toLowerCase()}@example.test`,
        phone: "1234567890",
        department: "Computer Science"
    };
}

test("student authentication migration is additive, rerunnable, and preserves student loans", async () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), "library-student-migration-"));
    const databasePath = path.join(tempDir, "legacy-v2.test.db");
    const lock = require("../database/maintenanceLock").acquireDatabaseLock(
        databasePath,
        "test-student-migration"
    );
    const database = new Database(databasePath);

    try {
        database.pragma("foreign_keys = ON");
        require("../database/migrations/001-current-schema").up(database);
        require("../database/migrations/002-fix-books-inventory-trigger").up(database);

        const studentId = database
            .prepare(
                `INSERT INTO students (usn, name, email, phone, department)
                 VALUES (?, ?, ?, ?, ?)`
            )
            .run("MIGRATE-STUDENT", "Migration Student", "migration@example.test", "1234567890", "Testing")
            .lastInsertRowid;
        const bookId = database
            .prepare(
                `INSERT INTO books
                    (isbn, title, author, category, total_copies, available_copies)
                 VALUES (?, ?, ?, ?, 1, 1)`
            )
            .run("MIGRATE-ISBN", "Migration Book", "Test Author", "Testing")
            .lastInsertRowid;
        const issueId = database
            .prepare(
                `INSERT INTO book_issues
                    (student_id, book_id, issue_date, due_date)
                 VALUES (?, ?, date('now'), date('now', '+14 days'))`
            )
            .run(studentId, bookId).lastInsertRowid;
        database.pragma("user_version = 2");
        Object.defineProperties(database, {
            databasePath: { value: databasePath },
            databaseFileExisted: { value: true }
        });

        const studentBefore = database
            .prepare("SELECT id, usn, name FROM students WHERE id = ?")
            .get(studentId);
        const issueBefore = database
            .prepare("SELECT id, student_id, book_id, due_date FROM book_issues WHERE id = ?")
            .get(issueId);

        const { migrateDatabase } = require("../database/migrate");
        const firstRun = await migrateDatabase(database, lock);
        assert.equal(firstRun.currentVersion, CURRENT_SCHEMA_VERSION);
        assert.deepEqual(
            database.prepare("SELECT id, usn, name FROM students WHERE id = ?").get(studentId),
            studentBefore
        );
        assert.deepEqual(
            database
                .prepare("SELECT id, student_id, book_id, due_date FROM book_issues WHERE id = ?")
                .get(issueId),
            issueBefore
        );
        assert.equal(
            database.prepare("SELECT password_hash FROM students WHERE id = ?").get(studentId)
                .password_hash,
            null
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

test("admins provision student accounts; students authenticate and see only their own library data", async () => {
    context.resetDatabase();

    const studentAResponse = await context.request("POST", "/api/students", {
        token: adminToken,
        body: studentInput("USN-SELF-A", "Student A")
    });
    const studentBResponse = await context.request("POST", "/api/students", {
        token: adminToken,
        body: studentInput("USN-SELF-B", "Student B")
    });
    assert.equal(studentAResponse.status, 201);
    assert.equal(studentBResponse.status, 201);
    const studentA = studentAResponse.body.student;
    const studentB = studentBResponse.body.student;

    const deniedProvisioning = await context.request(
        "PUT",
        `/api/students/${studentA.id}/account`,
        {
            token: jwt.sign(
                { sub: String(studentA.id), role: "student" },
                process.env.JWT_SECRET,
                { algorithm: "HS256", expiresIn: "1h" }
            ),
            body: { password: "Student-Password-A" }
        }
    );
    assert.equal(deniedProvisioning.status, 403);

    const unprovisionedLogin = await context.request("POST", "/api/auth/student-login", {
        token: null,
        body: { usn: studentB.usn, password: "Student-Password-B" }
    });
    assert.equal(unprovisionedLogin.status, 401);

    const weakPassword = await context.request(
        "PUT",
        `/api/students/${studentA.id}/account`,
        { token: adminToken, body: { password: "short" } }
    );
    assert.equal(weakPassword.status, 400);

    const passwordA = "Student-Password-A";
    const passwordB = "Student-Password-B";
    for (const [student, password] of [[studentA, passwordA], [studentB, passwordB]]) {
        const provisioned = await context.request(
            "PUT",
            `/api/students/${student.id}/account`,
            { token: adminToken, body: { password } }
        );
        assert.equal(provisioned.status, 200);
        assert.equal(provisioned.body.student.has_portal_account, true);
        assert.equal(JSON.stringify(provisioned.body).includes(password), false);

        const passwordHash = context.db
            .prepare("SELECT password_hash FROM students WHERE id = ?")
            .get(student.id).password_hash;
        assert.notEqual(passwordHash, password);
        assert.equal(await bcrypt.compare(password, passwordHash), true);
    }

    const studentList = await context.request("GET", "/api/students", { token: adminToken });
    assert.ok(studentList.body.students.every((student) => !("password_hash" in student)));

    const invalidLogin = await context.request("POST", "/api/auth/student-login", {
        token: null,
        body: { usn: studentA.usn, password: "incorrect-password" }
    });
    assert.equal(invalidLogin.status, 401);

    const loginA = await context.request("POST", "/api/auth/student-login", {
        token: null,
        body: { usn: studentA.usn.toLowerCase(), password: passwordA }
    });
    assert.equal(loginA.status, 200);
    assert.equal(loginA.body.student.id, studentA.id);
    assert.equal("password_hash" in loginA.body.student, false);
    const claimsA = jwt.verify(loginA.body.token, process.env.JWT_SECRET);
    assert.equal(claimsA.sub, String(studentA.id));
    assert.equal(claimsA.role, "student");

    const loginB = await context.request("POST", "/api/auth/student-login", {
        token: null,
        body: { usn: studentB.usn, password: passwordB }
    });
    assert.equal(loginB.status, 200);

    const bookResponse = await context.request("POST", "/api/books", {
        token: adminToken,
        body: {
            isbn: "STUDENT-SELF-BOOK",
            title: "Self Scope Book",
            author: "Test Author",
            category: "Testing",
            total_copies: 2
        }
    });
    assert.equal(bookResponse.status, 201);

    const issueAResponse = await context.request("POST", "/api/issues", {
        token: adminToken,
        body: { student_id: studentA.id, book_id: bookResponse.body.book.id }
    });
    const issueBResponse = await context.request("POST", "/api/issues", {
        token: adminToken,
        body: { student_id: studentB.id, book_id: bookResponse.body.book.id }
    });
    assert.equal(issueAResponse.status, 201);
    assert.equal(issueBResponse.status, 201);

    const overdueDate = context.dateOffset(-2);
    context.db
        .prepare("UPDATE book_issues SET due_date = ? WHERE id = ?")
        .run(overdueDate, issueAResponse.body.issue.id);
    context.db
        .prepare("UPDATE book_issues SET due_date = ? WHERE id = ?")
        .run(overdueDate, issueBResponse.body.issue.id);

    const adminCannotReadStudentPortal = await context.request("GET", "/api/student/me", {
        token: adminToken
    });
    const legacyAdminToken = context.signToken("1");
    const legacyAdminCannotReadStudentPortal = await context.request(
        "GET",
        "/api/student/me",
        { token: legacyAdminToken }
    );
    assert.equal(adminCannotReadStudentPortal.status, 403);
    assert.equal(legacyAdminCannotReadStudentPortal.status, 403);

    const selfA = await context.request(
        "GET",
        `/api/student/me?student_id=${studentB.id}`,
        { token: loginA.body.token }
    );
    assert.equal(selfA.status, 200);
    assert.equal(selfA.body.student.id, studentA.id);
    assert.deepEqual(selfA.body.issues.map((issue) => issue.id), [issueAResponse.body.issue.id]);
    assert.equal("password_hash" in selfA.body.student, false);
    assert.equal(selfA.body.fines.length, 1);
    assert.equal(selfA.body.fines[0].overdue_days, 2);
    assert.equal(selfA.body.fines[0].total_fine, 10);
    assert.equal(
        context.db.prepare("SELECT id FROM fines WHERE issue_id = ?").get(issueBResponse.body.issue.id),
        undefined
    );

    const fineId = selfA.body.fines[0].id;
    const payment = await context.request("POST", `/api/fines/${fineId}/payments`, {
        token: adminToken,
        body: { amount: "1.00" },
        idempotencyKey: "student-self-scope-payment"
    });
    assert.equal(payment.status, 201);

    const refreshedSelfA = await context.request("GET", "/api/student/me", {
        token: loginA.body.token
    });
    assert.equal(refreshedSelfA.body.fines[0].payments.length, 1);
    assert.equal(refreshedSelfA.body.fines[0].payments[0].amount, 1);

    const selfB = await context.request("GET", "/api/student/me", {
        token: loginB.body.token
    });
    assert.equal(selfB.body.student.id, studentB.id);
    assert.deepEqual(selfB.body.issues.map((issue) => issue.id), [issueBResponse.body.issue.id]);
    assert.equal(selfB.body.fines.length, 1);
    assert.equal(selfB.body.fines[0].overdue_days, 2);

    const adminRoutes = [
        ["GET", "/api/books"],
        ["POST", "/api/books"],
        ["GET", "/api/students"],
        ["PUT", `/api/students/${studentA.id}`],
        ["DELETE", `/api/students/${studentA.id}`],
        ["GET", "/api/issues"],
        ["POST", "/api/issues"],
        ["POST", `/api/issues/${issueAResponse.body.issue.id}/return`],
        ["GET", "/api/fines"],
        ["GET", `/api/fines/${fineId}/payments`],
        ["POST", `/api/fines/${fineId}/payments`],
        ["GET", "/api/analytics/summary"],
        ["GET", "/api/analytics/reports"]
    ];
    for (const [method, route] of adminRoutes) {
        const response = await context.request(method, route, { token: loginA.body.token });
        assert.equal(response.status, 403, `${method} ${route} should reject student tokens`);
    }

});
