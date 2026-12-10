const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const frontendPath = path.resolve(__dirname, "..", "..", "frontend");
const pageScripts = {
    "index.html": ["script.js"],
    "dashboard.html": ["dashboard.js"],
    "books.html": ["dashboard.js", "books.js"],
    "students.html": ["dashboard.js", "students.js"],
    "issue-books.html": ["dashboard.js", "issue-books.js"],
    "return-books.html": ["dashboard.js", "return-books.js"],
    "fines.html": ["dashboard.js", "fines.js"],
    "reports.html": ["dashboard.js", "reports.js"]
};
const apiContracts = {
    "script.js": ["/auth/login"],
    "dashboard.js": ["/analytics/summary"],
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
