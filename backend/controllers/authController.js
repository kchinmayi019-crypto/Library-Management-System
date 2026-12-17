
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { query } = require("../database/postgres");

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
        const result = await query(
            `SELECT id, name, email, password
             FROM admins
             WHERE LOWER(email) = LOWER($1)`,
            [email.trim()]
        );

        const admin = result.rows[0];

        if (!admin || !(await bcrypt.compare(password, admin.password))) {
            return res.status(401).json({ message: "Invalid email or password." });
        }

        const token = jwt.sign(
            { sub: String(admin.id), role: "admin" },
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

async function studentLogin(req, res, next) {
    const body = req.body;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        return res.status(400).json({ message: "USN and password are required." });
    }

    const { usn, password } = body;
    if (
        typeof usn !== "string" ||
        !usn.trim() ||
        usn.trim().length > 32 ||
        typeof password !== "string" ||
        password.length === 0 ||
        Buffer.byteLength(password, "utf8") > 72
    ) {
        return res.status(400).json({ message: "A valid USN and password are required." });
    }

    try {
        const result = await query(
            `SELECT id, usn, name, password_hash
             FROM students
             WHERE LOWER(usn) = LOWER($1)`,
            [usn.trim()]
        );

        const student = result.rows[0];

        if (
            !student ||
            !student.password_hash ||
            !(await bcrypt.compare(password, student.password_hash))
        ) {
            return res.status(401).json({ message: "Invalid USN or password." });
        }

        const token = jwt.sign(
            { sub: String(student.id), role: "student" },
            process.env.JWT_SECRET,
            { algorithm: "HS256", expiresIn: "1h" }
        );

        return res.status(200).json({
            message: "Login successful.",
            token,
            student: {
                id: student.id,
                usn: student.usn,
                name: student.name
            }
        });
    } catch (error) {
        return next(error);
    }
}

module.exports = { login, studentLogin };
