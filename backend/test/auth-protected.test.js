const assert = require("node:assert/strict");
const { test } = require("node:test");
const jwt = require("jsonwebtoken");
const { requireRole } = require("../middleware/authMiddleware");
const { createTestContext } = require("../testSupport/testContext");

const context = createTestContext();
const protectedRequests = [
    ["GET", "/api/books"],
    ["POST", "/api/books"],
    ["GET", "/api/students"],
    ["PUT", "/api/students/1"],
    ["GET", "/api/issues"],
    ["POST", "/api/issues"],
    ["POST", "/api/issues/1/return"],
    ["GET", "/api/fines"],
    ["POST", "/api/fines/1/payments"],
    ["GET", "/api/analytics/summary"],
    ["GET", "/api/analytics/reports"],
    ["GET", "/api/student/me"],
    ["GET", "/api/student/catalog"],
    ["GET", "/api/student/requests"],
    ["POST", "/api/student/requests"],
    ["GET", "/api/book-requests"],
    ["PUT", "/api/book-requests/1"]
];

test("all protected route groups reject missing, invalid, and expired JWTs", async () => {
    const invalidToken = "not.a.valid.jwt";
    const expiredToken = context.signToken("1", { expiresIn: "-1s" });

    for (const [method, route] of protectedRequests) {
        const missing = await context.request(method, route, { token: null });
        const invalid = await context.request(method, route, { token: invalidToken });
        const expired = await context.request(method, route, { token: expiredToken });

        for (const response of [missing, invalid, expired]) {
            assert.equal(response.status, 401, `${method} ${route} should require a valid JWT`);
            assert.equal(typeof response.body.message, "string");
        }
    }
});

test("admin routes reject JWTs carrying a member role", async () => {
    const memberToken = jwt.sign(
        { sub: "1", role: "member" },
        process.env.JWT_SECRET,
        { algorithm: "HS256", expiresIn: "1h" }
    );

    for (const [method, route] of protectedRequests) {
        const response = await context.request(method, route, { token: memberToken });
        assert.equal(response.status, 403, `${method} ${route} should reject member roles`);
        assert.equal(response.body.message, "Insufficient permissions.");
    }
});

test("role guards require an explicit matching role claim", () => {
    const memberToken = jwt.sign(
        { sub: "7", role: "member" },
        process.env.JWT_SECRET,
        { algorithm: "HS256", expiresIn: "1h" }
    );
    const adminToken = jwt.sign(
        { sub: "1", role: "admin" },
        process.env.JWT_SECRET,
        { algorithm: "HS256", expiresIn: "1h" }
    );
    const legacyToken = jwt.sign(
        { sub: "1" },
        process.env.JWT_SECRET,
        { algorithm: "HS256", expiresIn: "1h" }
    );

    function runGuard(token) {
        const request = { get: () => `Bearer ${token}` };
        const response = {
            statusCode: 200,
            status(code) {
                this.statusCode = code;
                return this;
            },
            json(body) {
                this.body = body;
                return this;
            }
        };
        let nextCalled = false;
        requireRole("member")(request, response, () => {
            nextCalled = true;
        });
        return { request, response, nextCalled };
    }

    const allowed = runGuard(memberToken);
    assert.equal(allowed.nextCalled, true);
    assert.deepEqual(allowed.request.auth, { id: 7, role: "member" });

    for (const token of [adminToken, legacyToken]) {
        const rejected = runGuard(token);
        assert.equal(rejected.nextCalled, false);
        assert.equal(rejected.response.statusCode, 403);
    }
});
