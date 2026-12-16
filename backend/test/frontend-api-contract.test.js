const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const frontendPath = path.resolve(__dirname, "..", "..", "frontend");
const pageScripts = {
    "index.html": ["script.js"],
    "dashboard.html": ["dashboard.js"],
    "student-dashboard.html": ["student-dashboard.js"],
    "books.html": ["dashboard.js", "books.js"],
    "students.html": ["dashboard.js", "students.js"],
    "issue-books.html": ["dashboard.js", "issue-books.js"],
    "return-books.html": ["dashboard.js", "return-books.js"],
    "fines.html": ["dashboard.js", "fines.js"],
    "reports.html": ["dashboard.js", "reports.js"]
};
const apiContracts = {
    "script.js": ["/auth/login", "/auth/student-login"],
    "dashboard.js": ["/analytics/summary", "/book-requests"],
    "student-dashboard.js": ["/student/me", "/student/catalog", "/student/requests"],
    "books.js": ["/books"],
    "students.js": ["/students"],
    "issue-books.js": ["/books", "/students", "/issues"],
    "return-books.js": ["/issues"],
    "fines.js": ["/fines"],
    "reports.js": ["/analytics/reports"]
};

test("frontend pages load runtime and API configuration before their feature scripts", () => {
    for (const [page, featureScripts] of Object.entries(pageScripts)) {
        const html = fs.readFileSync(path.join(frontendPath, page), "utf8");
        const runtimeConfigIndex = html.indexOf('src="runtime-config.js"');
        const apiConfigIndex = html.indexOf('src="api-config.js"');

        assert.notEqual(runtimeConfigIndex, -1, `${page} should load runtime-config.js`);
        assert.notEqual(apiConfigIndex, -1, `${page} should load api-config.js`);
        assert.ok(runtimeConfigIndex < apiConfigIndex, `${page} should load runtime config first`);

        let previousScriptIndex = apiConfigIndex;
        for (const script of featureScripts) {
            const scriptIndex = html.indexOf(`src="${script}"`);
            assert.notEqual(scriptIndex, -1, `${page} should load ${script}`);
            assert.ok(scriptIndex > previousScriptIndex, `${page} should load ${script} after API config`);
            previousScriptIndex = scriptIndex;
        }
    }
});

test("frontend modules use the centralized API URL helper and expected API paths", () => {
    for (const [script, paths] of Object.entries(apiContracts)) {
        const source = fs.readFileSync(path.join(frontendPath, script), "utf8");
        for (const apiPath of paths) {
            assert.ok(
                source.includes(`window.apiUrl("${apiPath}")`),
                `${script} should configure ${apiPath} through window.apiUrl`
            );
        }
        assert.doesNotMatch(
            source,
            /https?:\/\/(?:localhost|127\.0\.0\.1):\d+\/api/,
            `${script} must not hardcode a local API origin`
        );
    }
});

test("central API helper joins configured origins and rejects invalid paths or production HTTP", () => {
    const source = fs.readFileSync(path.join(frontendPath, "api-config.js"), "utf8");
    const window = {
        LMS_RUNTIME_CONFIG: {
            apiBaseUrl: "https://library.example.test/api/",
            isProduction: true
        }
    };
    vm.runInNewContext(source, { window, URL });
    assert.equal(window.apiUrl("/books"), "https://library.example.test/api/books");
    assert.throws(() => window.apiUrl("books"), /API paths must start with a slash/);

    const invalidWindow = {
        LMS_RUNTIME_CONFIG: {
            apiBaseUrl: "http://library.example.test/api",
            isProduction: true
        }
    };
    assert.throws(
        () => vm.runInNewContext(source, { window: invalidWindow, URL }),
        /HTTPS in production/
    );
});

test("fine payment form persists and sends an idempotency key for retries", () => {
    const source = fs.readFileSync(path.join(frontendPath, "fines.js"), "utf8");
    assert.match(source, /finePaymentAttempt:\$\{fineId\}/);
    assert.match(source, /window\.crypto\.randomUUID\(\)/);
    assert.match(source, /"Idempotency-Key": idempotencyKey/);
});

test("student pages stay separate from the admin dashboard and use the self-scoped API", () => {
    const loginPage = fs.readFileSync(path.join(frontendPath, "index.html"), "utf8");
    const loginScript = fs.readFileSync(path.join(frontendPath, "script.js"), "utf8");
    const page = fs.readFileSync(path.join(frontendPath, "student-dashboard.html"), "utf8");
    const script = fs.readFileSync(path.join(frontendPath, "student-dashboard.js"), "utf8");
    const studentManager = fs.readFileSync(path.join(frontendPath, "students.js"), "utf8");

    assert.match(loginPage, /id="admin-login-option"[^>]*>[\s\S]*?Admin Login/);
    assert.match(loginPage, /id="student-login-option"[^>]*>[\s\S]*?Student Login/);
    assert.match(loginScript, /window\.apiUrl\("\/auth\/login"\)/);
    assert.match(loginScript, /window\.apiUrl\("\/auth\/student-login"\)/);
    assert.match(loginScript, /sessionStorage\.setItem\("studentToken", result\.token\)/);
    assert.doesNotMatch(page, /src="dashboard\.js"/);
    assert.match(page, /src="student-dashboard\.js"/);
    assert.match(script, /window\.apiUrl\("\/student\/me"\)/);
    assert.doesNotMatch(script, /password_hash|student_id\s*=/i);
    assert.doesNotMatch(script, /console\.(?:log|error|warn)\s*\(/);
    assert.match(studentManager, /\/\$\{studentId\}\/account/);
    assert.match(studentManager, /JSON\.stringify\(\{ password \}\)/);
    assert.match(studentManager, /skipSuccessBody:\s*true/);
    assert.doesNotMatch(studentManager, /console\.(?:log|error|warn)\s*\([^)]*password/i);
});

test("book catalogue and request UIs use their role-scoped APIs without client-supplied student IDs", () => {
    const adminPage = fs.readFileSync(path.join(frontendPath, "dashboard.html"), "utf8");
    const adminScript = fs.readFileSync(path.join(frontendPath, "dashboard.js"), "utf8");
    const studentPage = fs.readFileSync(path.join(frontendPath, "student-dashboard.html"), "utf8");
    const studentScript = fs.readFileSync(path.join(frontendPath, "student-dashboard.js"), "utf8");

    assert.match(adminPage, /id="book-requests-list"/);
    assert.match(adminScript, /window\.apiUrl\("\/book-requests"\)/);
    assert.match(adminScript, /method:\s*"PUT"/);
    assert.match(adminScript, /JSON\.stringify\(\{ status: decision \}\)/);
    assert.match(adminScript, /Issue the book separately from Issue Books/);
    assert.match(studentPage, /id="catalog-search-form"/);
    assert.match(studentPage, /id="student-requests-list"/);
    assert.match(studentScript, /JSON\.stringify\(\{ book_id: bookId \}\)/);
    assert.doesNotMatch(studentScript, /student_id\s*:/);
    assert.doesNotMatch(studentScript, /adminToken|\/book-requests/);
});
