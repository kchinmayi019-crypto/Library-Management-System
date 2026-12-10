const LOCAL_DEVELOPMENT_ORIGINS = [
    "http://localhost:5501",
    "http://127.0.0.1:5501"
];
const ALLOWED_METHODS = ["GET", "POST", "PUT", "DELETE", "OPTIONS"];
const ALLOWED_HEADERS = ["Authorization", "Content-Type", "Idempotency-Key"];

function parsePort(value) {
    if (value === undefined || value === "") {
        return 5000;
    }

    if (typeof value !== "string" || !/^\d+$/.test(value)) {
        throw new Error("PORT must be an integer from 1 to 65535.");
    }

    const port = Number(value);
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
        throw new Error("PORT must be an integer from 1 to 65535.");
    }
    return port;
}

function parseAllowedOrigins(value, isProduction) {
    if (value === undefined || value.trim() === "") {
        if (isProduction) {
            throw new Error("CORS_ORIGINS must be set in production.");
        }
        return [...LOCAL_DEVELOPMENT_ORIGINS];
    }

    const origins = [...new Set(value.split(",").map((origin) => origin.trim()).filter(Boolean))];
    if (origins.length === 0) {
        throw new Error("CORS_ORIGINS must contain at least one frontend origin.");
    }

    for (const origin of origins) {
        let parsedOrigin;
        try {
            parsedOrigin = new URL(origin);
        } catch {
            throw new Error("CORS_ORIGINS must be a comma-separated list of valid origins.");
        }

        if (
            !["http:", "https:"].includes(parsedOrigin.protocol) ||
            parsedOrigin.origin !== origin
        ) {
            throw new Error(
                "Each CORS_ORIGINS entry must be an origin only, without a path or trailing slash."
            );
        }
        if (isProduction && parsedOrigin.protocol !== "https:") {
            throw new Error("Production CORS_ORIGINS entries must use HTTPS.");
        }
    }

    return origins;
}

function parseTrustedProxyHops(value, isProduction) {
    if (value === undefined || value.trim() === "") {
        if (isProduction) {
            throw new Error("TRUST_PROXY_HOPS must be set for production behind a trusted proxy.");
        }
        return 0;
    }

    if (!/^\d+$/.test(value)) {
        throw new Error("TRUST_PROXY_HOPS must be a non-negative integer.");
    }

    const hops = Number(value);
    if (!Number.isSafeInteger(hops) || (isProduction && hops < 1)) {
        throw new Error("TRUST_PROXY_HOPS must be at least 1 in production.");
    }
    return hops;
}

function loadServerConfig(env = process.env) {
    const nodeEnv = env.NODE_ENV || "development";
    if (!["development", "test", "production"].includes(nodeEnv)) {
        throw new Error("NODE_ENV must be development, test, or production.");
    }

    const isProduction = nodeEnv === "production";
    return {
        nodeEnv,
        isProduction,
        port: parsePort(env.PORT),
        allowedOrigins: parseAllowedOrigins(env.CORS_ORIGINS, isProduction),
        trustProxyHops: parseTrustedProxyHops(env.TRUST_PROXY_HOPS, isProduction),
        allowedMethods: [...ALLOWED_METHODS],
        allowedHeaders: [...ALLOWED_HEADERS]
    };
}

module.exports = { loadServerConfig };
