
const express = require("express");
const cors = require("cors");

function createApp(config) {
    const app = express();

    app.set("trust proxy", config.trustProxyHops || false);

    // 1. Handle CORS and browser OPTIONS preflight requests first.
    app.use(
        cors({
            origin(origin, callback) {
                if (!origin) {
                    return callback(null, false);
                }

                return callback(
                    null,
                    config.allowedOrigins.includes(origin) ? origin : false
                );
            },
            methods: config.allowedMethods,
            allowedHeaders: config.allowedHeaders,
            credentials: false,
            optionsSuccessStatus: 204
        })
    );

    // 2. Security middleware.
    app.use((req, res, next) => {
        if (config.isProduction && !req.secure) {
            return res.status(400).json({
                message: "HTTPS is required. Connect through the configured TLS reverse proxy."
            });
        }

        const origin = req.get("Origin");

        if (origin && !config.allowedOrigins.includes(origin)) {
            return res.status(403).json({
                message: "This frontend origin is not allowed."
            });
        }

        return next();
    });

    // 3. Parse JSON request bodies.
    app.use(express.json());

    // 4. API routes.
    app.use("/api/auth", require("./routes/authRoutes"));
    app.use("/api/student", require("./routes/studentPortalRoutes"));
    app.use("/api/book-requests", require("./routes/bookRequestsRoutes"));
    app.use("/api/books", require("./routes/booksRoutes"));
    app.use("/api/students", require("./routes/studentsRoutes"));
    app.use("/api/issues", require("./routes/issuesRoutes"));
    app.use("/api/fines", require("./routes/finesRoutes"));
    app.use("/api/analytics", require("./routes/analyticsRoutes"));

    // 5. Backend root route.
    app.get("/", (req, res) => {
        res.send("Library Management System Backend is running!");
    });

    return app;
}

module.exports = createApp;
