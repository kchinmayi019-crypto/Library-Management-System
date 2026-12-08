const fs = require("node:fs");
const path = require("node:path");

function buildFrontendRuntimeConfig(env = process.env) {
    const isProduction = env.NODE_ENV === "production";
    let apiBaseUrl = env.FRONTEND_API_BASE_URL;

    if (!apiBaseUrl) {
        if (isProduction) {
            throw new Error("FRONTEND_API_BASE_URL must be set in production.");
        }
        const port = env.PORT || "5000";
        if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
            throw new Error("PORT must be an integer from 1 to 65535.");
        }
        apiBaseUrl = `http://localhost:${port}/api`;
    }

    let parsedUrl;
    try {
        parsedUrl = new URL(apiBaseUrl);
    } catch {
        throw new Error("FRONTEND_API_BASE_URL must be a valid absolute URL ending in /api.");
    }

    if (
        !["http:", "https:"].includes(parsedUrl.protocol) ||
        parsedUrl.username ||
        parsedUrl.password ||
        parsedUrl.search ||
        parsedUrl.hash ||
        !parsedUrl.pathname.replace(/\/+$/, "").endsWith("/api")
    ) {
        throw new Error(
            "FRONTEND_API_BASE_URL must be an HTTP(S) API URL ending in /api, without credentials or query values."
        );
    }
    if (isProduction && parsedUrl.protocol !== "https:") {
        throw new Error("FRONTEND_API_BASE_URL must use HTTPS in production.");
    }

    return {
        apiBaseUrl: `${parsedUrl.origin}${parsedUrl.pathname.replace(/\/+$/, "")}`,
        isProduction
    };
}

function writeFrontendRuntimeConfig(env = process.env, outputPath) {
    const config = buildFrontendRuntimeConfig(env);
    const targetPath =
        outputPath ||
        path.resolve(__dirname, "..", "..", "frontend", "runtime-config.js");
    const source = `window.LMS_RUNTIME_CONFIG = Object.freeze(${JSON.stringify(config)});\n`;
    fs.writeFileSync(targetPath, source, "utf8");
    return targetPath;
}

module.exports = { buildFrontendRuntimeConfig, writeFrontendRuntimeConfig };
