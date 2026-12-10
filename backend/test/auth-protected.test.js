const assert = require("node:assert/strict");
const { test } = require("node:test");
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
    ["GET", "/api/analytics/reports"]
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
