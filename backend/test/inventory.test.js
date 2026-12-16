const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { after, before, test } = require("node:test");
const express = require("express");
const jwt = require("jsonwebtoken");

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "library-inventory-"));
const databasePath = path.join(tempDir, "library.test.db");
const jwtSecret = "inventory-tests-use-an-isolated-secret";
process.env.LIBRARY_DB_PATH = databasePath;
process.env.LIBRARY_BACKUP_DIR = path.join(tempDir, "backups");
process.env.JWT_SECRET = jwtSecret;

const { acquireDatabaseLock } = require("../database/maintenanceLock");
const lock = acquireDatabaseLock(databasePath, "test-inventory");
const { openDatabase } = require("../database/connection");
const db = openDatabase(lock);
const initializeDatabase = require("../database/init");

const app = express();
app.use(express.json());
app.use("/api/books", require("../routes/booksRoutes"));
app.use("/api/issues", require("../routes/issuesRoutes"));
app.use("/api/fines", require("../routes/finesRoutes"));
app.use("/api/analytics", require("../routes/analyticsRoutes"));

const token = jwt.sign({}, jwtSecret, { subject: "1", expiresIn: "1h" });
let server;
let baseUrl;

before(async () => {
    await initializeDatabase(lock);
    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
    if (server) {
        await new Promise((resolve, reject) => {
            server.close((error) => (error ? reject(error) : resolve()));
        });
    }
    db.close();
    lock.release();
    fs.rmSync(tempDir, { recursive: true, force: true });
});

async function request(method, route, body) {
    const response = await fetch(`${baseUrl}${route}`, {
        method,
        headers: {
            Authorization: `Bearer ${token}`,
            ...(body ? { "Content-Type": "application/json" } : {})
        },
        ...(body ? { body: JSON.stringify(body) } : {})
    });
    return { status: response.status, body: await response.json() };
}

function bookInput(isbn, totalCopies, overrides = {}) {
    return {
        isbn,
        title: `Title ${isbn}`,
        author: "Test Author",
        category: "Testing",
        publisher: "Test Publisher",
        total_copies: totalCopies,
        ...overrides
    };
}

test("inventory stays consistent across edits, issues, returns, and dependent APIs", async () => {
    const studentId = db
        .prepare(
            `INSERT INTO students (usn, name, email, phone, department)
             VALUES (?, ?, ?, ?, ?)`
        )
        .run("INVTEST01", "Inventory Test", "inventory@example.test", "1234567890", "Testing")
        .lastInsertRowid;

    const created = await request(
        "POST",
        "/api/books",
        bookInput("INV-ISBN-1", 4, { available_copies: 1 })
    );
    assert.equal(created.status, 201);
    const book = created.body.book;
    assert.equal(book.available_copies, 4);

    const issued = await request("POST", "/api/issues", {
        student_id: studentId,
        book_id: book.id
    });
    assert.equal(issued.status, 201);
    assert.equal(db.prepare("SELECT available_copies FROM books WHERE id = ?").get(book.id).available_copies, 3);

    const tooFewCopies = await request(
        "PUT",
        `/api/books/${book.id}`,
        bookInput("INV-ISBN-1", 0)
    );
    assert.equal(tooFewCopies.status, 409);

    const increasedTotal = await request(
        "PUT",
        `/api/books/${book.id}`,
        bookInput("INV-ISBN-1", 5, { available_copies: 0 })
    );
    assert.equal(increasedTotal.status, 200);
    assert.equal(increasedTotal.body.book.available_copies, 4);

    assert.throws(
        () =>
            db
                .prepare("UPDATE books SET available_copies = 5 WHERE id = ?")
                .run(book.id),
        /Book inventory must match/
    );

    const returned = await request("POST", `/api/issues/${issued.body.issue.id}/return`);
    assert.equal(returned.status, 200);
    assert.equal(db.prepare("SELECT available_copies FROM books WHERE id = ?").get(book.id).available_copies, 5);

    const duplicateReturn = await request("POST", `/api/issues/${issued.body.issue.id}/return`);
    assert.equal(duplicateReturn.status, 409);
    assert.equal(db.prepare("SELECT available_copies FROM books WHERE id = ?").get(book.id).available_copies, 5);

    const deleteWithHistory = await request("DELETE", `/api/books/${book.id}`);
    assert.equal(deleteWithHistory.status, 409);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM book_issues WHERE book_id = ?").get(book.id).count, 1);

    const limitedBookResponse = await request(
        "POST",
        "/api/books",
        bookInput("INV-ISBN-2", 1)
    );
    assert.equal(limitedBookResponse.status, 201);
    const limitedBook = limitedBookResponse.body.book;

    const concurrentIssues = await Promise.all(
        Array.from({ length: 8 }, () =>
            request("POST", "/api/issues", {
                student_id: studentId,
                book_id: limitedBook.id
            })
        )
    );
    assert.equal(concurrentIssues.filter((result) => result.status === 201).length, 1);
    assert.equal(concurrentIssues.filter((result) => result.status === 409).length, 7);
    assert.equal(db.prepare("SELECT available_copies FROM books WHERE id = ?").get(limitedBook.id).available_copies, 0);
    assert.equal(
        db.prepare("SELECT COUNT(*) AS count FROM book_issues WHERE book_id = ? AND status = 'issued'").get(limitedBook.id).count,
        1
    );

    assert.throws(
        () =>
            db
                .prepare(
                    `UPDATE books
                     SET total_copies = 0, available_copies = 0
                     WHERE id = ?`
                )
                .run(limitedBook.id),
        /Book inventory must match/
    );
    assert.throws(
        () =>
            db
                .prepare("UPDATE books SET available_copies = -1 WHERE id = ?")
                .run(limitedBook.id),
        /CHECK constraint failed/
    );
    assert.throws(
        () =>
            db
                .prepare("UPDATE books SET available_copies = 2 WHERE id = ?")
                .run(limitedBook.id),
        /CHECK constraint failed/
    );

    const today = db.prepare("SELECT date('now') AS issue_date, date('now', '+14 days') AS due_date").get();
    assert.throws(
        () =>
            db
                .prepare(
                    `INSERT INTO book_issues (
                        student_id, book_id, issue_date, due_date, return_date, status
                    ) VALUES (?, ?, ?, ?, NULL, 'issued')`
                )
                .run(studentId, limitedBook.id, today.issue_date, today.due_date),
        /No copies are available/
    );

    const deleteActive = await request("DELETE", `/api/books/${limitedBook.id}`);
    assert.equal(deleteActive.status, 409);

    const unusedBookResponse = await request(
        "POST",
        "/api/books",
        bookInput("INV-ISBN-3", 2)
    );
    assert.equal(unusedBookResponse.status, 201);
    const deleteUnused = await request(
        "DELETE",
        `/api/books/${unusedBookResponse.body.book.id}`
    );
    assert.equal(deleteUnused.status, 200);

    const fines = await request("GET", "/api/fines");
    const summary = await request("GET", "/api/analytics/summary");
    const reports = await request("GET", "/api/analytics/reports");
    assert.equal(fines.status, 200);
    assert.equal(summary.status, 200);
    assert.equal(reports.status, 200);
    assert.equal(reports.body.recent_issues.length, 2);
    assert.equal(reports.body.recent_returns.length, 1);

    assert.equal(db.pragma("foreign_key_check").length, 0);
    assert.equal(
        db.prepare(
            `SELECT COUNT(*) AS count
             FROM books AS book
             WHERE book.available_copies <> book.total_copies - (
                 SELECT COUNT(*)
                 FROM book_issues AS issue
                 WHERE issue.book_id = book.id AND issue.status = 'issued'
             )`
        ).get().count,
        0
    );
});
