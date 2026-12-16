const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { after, before, test } = require("node:test");
const vm = require("node:vm");
const express = require("express");
const jwt = require("jsonwebtoken");

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "library-deployment-config-"));
process.env.LIBRARY_DB_PATH = path.join(tempDir, "library.test.db");
process.env.LIBRARY_BACKUP_DIR = path.join(tempDir, "backups");
process.env.JWT_SECRET = "deployment-config-tests-use-an-isolated-secret";

const { acquireDatabaseLock } = require("../database/maintenanceLock");
const lock = acquireDatabaseLock(process.env.LIBRARY_DB_PATH, "test-deployment");
const { openDatabase } = require("../database/connection");
const db = openDatabase(lock);
const initializeDatabase = require("../database/init");

const createApp = require("../app");
const { buildFrontendRuntimeConfig, writeFrontendRuntimeConfig } = require("../config/frontendConfig");
const { loadServerConfig } = require("../config/serverConfig");

before(async () => {
    await initializeDatabase(lock);
});

after(() => {
    db.close();
    lock.release();
    fs.rmSync(tempDir, { recursive: true, force: true });
});

async function withServer(config, callback) {
    const server = createApp(config).listen(0, "127.0.0.1");
    await new Promise((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
    });

    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    try {
        await callback(baseUrl);
    } finally {
        await new Promise((resolve, reject) => {
            server.close((error) => (error ? reject(error) : resolve()));
        });
    }
}

test("local configuration defaults to HTTP development origins and API URL", () => {
    const config = loadServerConfig({ NODE_ENV: "development" });
    assert.equal(config.port, 5000);
    assert.equal(config.trustProxyHops, 0);
    assert.deepEqual(config.allowedOrigins, [
        "http://localhost:5501",
        "http://127.0.0.1:5501"
    ]);

    const runtimeConfig = buildFrontendRuntimeConfig({ NODE_ENV: "development" });
    assert.deepEqual(runtimeConfig, {
        apiBaseUrl: "http://localhost:5000/api",
        isProduction: false
    });

    const frontendContext = {
        URL,
        window: { LMS_RUNTIME_CONFIG: runtimeConfig }
    };
    vm.runInNewContext(
        fs.readFileSync(path.resolve(__dirname, "..", "..", "frontend", "api-config.js"), "utf8"),
        frontendContext
    );
    assert.equal(frontendContext.window.apiUrl("/auth/login"), "http://localhost:5000/api/auth/login");
});

test("frontend runtime config is generated without secrets and production requires HTTPS", () => {
    const outputPath = path.join(tempDir, "runtime-config.js");
    writeFrontendRuntimeConfig(
        {
            NODE_ENV: "production",
            FRONTEND_API_BASE_URL: "https://api.example.test/library/api"
        },
        outputPath
    );
    const source = fs.readFileSync(outputPath, "utf8");
    assert.match(source, /https:\/\/api\.example\.test\/library\/api/);
    assert.doesNotMatch(source, /JWT_SECRET|deployment-config-tests-use-an-isolated-secret/);
    assert.throws(
        () =>
            buildFrontendRuntimeConfig({
                NODE_ENV: "production",
                FRONTEND_API_BASE_URL: "http://api.example.test/api"
            }),
        /must use HTTPS/
    );
    assert.throws(
        () => buildFrontendRuntimeConfig({ NODE_ENV: "production" }),
        /FRONTEND_API_BASE_URL/
    );
});

test("invalid deployment configuration fails with actionable errors", () => {
    assert.throws(
        () => loadServerConfig({ NODE_ENV: "production" }),
        /CORS_ORIGINS/
    );
    assert.throws(
        () =>
            loadServerConfig({
                NODE_ENV: "production",
                CORS_ORIGINS: "https://frontend.example.test"
            }),
        /TRUST_PROXY_HOPS/
    );
    assert.throws(
        () =>
            loadServerConfig({
                NODE_ENV: "production",
                CORS_ORIGINS: "http://frontend.example.test",
                TRUST_PROXY_HOPS: "1"
            }),
        /must use HTTPS/
    );
    assert.throws(
        () =>
            loadServerConfig({
                NODE_ENV: "development",
                CORS_ORIGINS: "*"
            }),
        /valid origins/
    );
});

test("CORS allows configured origins and authenticated Bearer requests only", async () => {
    const config = loadServerConfig({
        NODE_ENV: "development",
        CORS_ORIGINS: "http://localhost:5501,http://127.0.0.1:5501"
    });
    const token = jwt.sign({ sub: "1" }, process.env.JWT_SECRET, {
        algorithm: "HS256",
        expiresIn: "1h"
    });

    await withServer(config, async (baseUrl) => {
        const preflight = await fetch(`${baseUrl}/api/books`, {
            method: "OPTIONS",
            headers: {
                Origin: "http://127.0.0.1:5501",
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers": "authorization,idempotency-key"
            }
        });
        assert.equal(preflight.status, 204);
        assert.equal(
            preflight.headers.get("access-control-allow-origin"),
            "http://127.0.0.1:5501"
        );
        assert.match(preflight.headers.get("access-control-allow-methods"), /GET/);
        assert.match(preflight.headers.get("access-control-allow-methods"), /PUT/);
        assert.match(preflight.headers.get("access-control-allow-headers"), /authorization/i);
        assert.match(preflight.headers.get("access-control-allow-headers"), /idempotency-key/i);
        assert.equal(preflight.headers.get("access-control-allow-credentials"), null);

        const authenticated = await fetch(`${baseUrl}/api/books`, {
            headers: {
                Origin: "http://127.0.0.1:5501",
                Authorization: `Bearer ${token}`
            }
        });
        assert.equal(authenticated.status, 200);
        assert.equal(
            authenticated.headers.get("access-control-allow-origin"),
            "http://127.0.0.1:5501"
        );

        const rejected = await fetch(`${baseUrl}/api/books`, {
            headers: {
                Origin: "https://untrusted.example.test",
                Authorization: `Bearer ${token}`
            }
        });
        assert.equal(rejected.status, 403);
        assert.equal(rejected.headers.get("access-control-allow-origin"), null);
        assert.match((await rejected.json()).message, /origin is not allowed/i);
    });
});

test("production requires HTTPS forwarded by the configured reverse proxy", async () => {
    const config = loadServerConfig({
        NODE_ENV: "production",
        CORS_ORIGINS: "https://frontend.example.test",
        TRUST_PROXY_HOPS: "1"
    });
    const token = jwt.sign({ sub: "1" }, process.env.JWT_SECRET, {
        algorithm: "HS256",
        expiresIn: "1h"
    });

    await withServer(config, async (baseUrl) => {
        const insecure = await fetch(`${baseUrl}/api/books`, {
            headers: {
                Origin: "https://frontend.example.test",
                Authorization: `Bearer ${token}`
            }
        });
        assert.equal(insecure.status, 400);
        assert.match((await insecure.json()).message, /HTTPS is required/);

        const secureThroughProxy = await fetch(`${baseUrl}/api/books`, {
            headers: {
                Origin: "https://frontend.example.test",
                Authorization: `Bearer ${token}`,
                "X-Forwarded-Proto": "https"
            }
        });
        assert.equal(secureThroughProxy.status, 200);
        assert.equal(
            secureThroughProxy.headers.get("access-control-allow-origin"),
            "https://frontend.example.test"
        );
    });
});
