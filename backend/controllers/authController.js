const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const db = require("../database/connection");

async function login(req, res, next) {
    const body = req.body;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        return res.status(400).json({ message: "Email and password are required." });
    }

    const { email, password } = body;
    if (
        typeof email !== "string" ||
        typeof password !== "string" ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ||
        password.length === 0
    ) {
        return res.status(400).json({ message: "A valid email and password are required." });
    }

    try {
        const admin = db
            .prepare(
                "SELECT id, name, email, password FROM admins WHERE email = ? COLLATE NOCASE"
            )
            .get(email.trim());

        if (!admin || !(await bcrypt.compare(password, admin.password))) {
            return res.status(401).json({ message: "Invalid email or password." });
        }

        const token = jwt.sign(
            { sub: String(admin.id) },
            process.env.JWT_SECRET,
            { algorithm: "HS256", expiresIn: "1h" }
        );

        return res.status(200).json({
            message: "Login successful.",
            token,
            admin: {
                id: admin.id,
                name: admin.name,
                email: admin.email
            }
        });
    } catch (error) {
        return next(error);
    }
}

module.exports = { login };
