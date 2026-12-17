
const bcrypt = require("bcryptjs");
const { query } = require("../database/postgres");

const STUDENT_COLUMNS =
    "id, usn, name, email, phone, department, created_at";

function validateStudentInput(body) {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        return { error: "Student details are required." };
    }

    const textFields = [
        ["usn", 32],
        ["name", 160],
        ["email", 254],
        ["phone", 30],
        ["department", 120]
    ];

    const student = {};

    for (const [field, maxLength] of textFields) {
        if (typeof body[field] !== "string") {
            return { error: `${field} is required.` };
        }

        student[field] = body[field].trim();

        if (!student[field] || student[field].length > maxLength) {
            return {
                error: `${field} must be provided and no longer than ${maxLength} characters.`
            };
        }
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(student.email)) {
        return { error: "email must be a valid email address." };
    }

    const phoneDigits = student.phone.replace(/\D/g, "");

    if (
        !/^\+?[\d().\s-]+$/.test(student.phone) ||
        phoneDigits.length < 7 ||
        phoneDigits.length > 15
    ) {
        return { error: "phone must contain between 7 and 15 digits." };
    }

    return { student };
}

function parseStudentId(value) {
    if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) {
        return null;
    }

    const id = Number(value);
    return Number.isSafeInteger(id) ? id : null;
}

function isUniqueConstraint(error) {
    return error.code === "23505";
}

async function listStudents(req, res, next) {
    try {
        const search = req.query.search;

        if (search !== undefined && typeof search !== "string") {
            return res.status(400).json({
                message: "search must be a single text value."
            });
        }

        const term = search ? `%${search.trim()}%` : "";

        const result = term
            ? await query(
                `SELECT ${STUDENT_COLUMNS}
                 FROM students
                 WHERE usn ILIKE $1
                    OR name ILIKE $1
                    OR department ILIKE $1
                 ORDER BY id DESC`,
                [term]
            )
            : await query(
                `SELECT ${STUDENT_COLUMNS}
                 FROM students
                 ORDER BY id DESC`
            );

        return res.status(200).json({ students: result.rows });
    } catch (error) {
        return next(error);
    }
}

async function createStudent(req, res, next) {
    const validation = validateStudentInput(req.body);

    if (validation.error) {
        return res.status(400).json({ message: validation.error });
    }

    const { student } = validation;

    try {
        const result = await query(
            `INSERT INTO students (usn, name, email, phone, department)
             VALUES ($1, $2, $3, $4, $5)
             RETURNING ${STUDENT_COLUMNS}`,
            [
                student.usn,
                student.name,
                student.email,
                student.phone,
                student.department
            ]
        );

        return res.status(201).json({ student: result.rows[0] });
    } catch (error) {
        if (isUniqueConstraint(error)) {
            return res.status(409).json({
                message: "A student with that USN already exists."
            });
        }
        return next(error);
    }
}

async function updateStudent(req, res, next) {
    const id = parseStudentId(req.params.id);

    if (id === null) {
        return res.status(400).json({
            message: "Student ID must be a positive whole number."
        });
    }

    const validation = validateStudentInput(req.body);

    if (validation.error) {
        return res.status(400).json({ message: validation.error });
    }

    const { student } = validation;

    try {
        const result = await query(
            `UPDATE students
             SET usn = $1, name = $2, email = $3,
                 phone = $4, department = $5
             WHERE id = $6
             RETURNING ${STUDENT_COLUMNS}`,
            [
                student.usn,
                student.name,
                student.email,
                student.phone,
                student.department,
                id
            ]
        );

        if (result.rowCount === 0) {
            return res.status(404).json({ message: "Student not found." });
        }

        return res.status(200).json({ student: result.rows[0] });
    } catch (error) {
        if (isUniqueConstraint(error)) {
            return res.status(409).json({
                message: "A student with that USN already exists."
            });
        }
        return next(error);
    }
}

async function deleteStudent(req, res, next) {
    const id = parseStudentId(req.params.id);

    if (id === null) {
        return res.status(400).json({
            message: "Student ID must be a positive whole number."
        });
    }

    try {
        const result = await query(
            "DELETE FROM students WHERE id = $1",
            [id]
        );

        if (result.rowCount === 0) {
            return res.status(404).json({ message: "Student not found." });
        }

        return res.status(200).json({
            message: "Student deleted successfully."
        });
    } catch (error) {
        if (error.code === "23503") {
            return res.status(409).json({
                message: "This student is referenced by issue records and cannot be deleted."
            });
        }
        return next(error);
    }
}

async function provisionStudentAccount(req, res, next) {
    const id = parseStudentId(req.params.id);

    if (id === null) {
        return res.status(400).json({
            message: "Student ID must be a positive whole number."
        });
    }

    const body = req.body;

    if (
        !body ||
        typeof body !== "object" ||
        Array.isArray(body) ||
        typeof body.password !== "string" ||
        body.password.length < 12 ||
        Buffer.byteLength(body.password, "utf8") > 72
    ) {
        return res.status(400).json({
            message: "A student login password must be at least 12 characters and no more than 72 UTF-8 bytes."
        });
    }

    try {
        const studentResult = await query(
            "SELECT id, usn FROM students WHERE id = $1",
            [id]
        );

        const student = studentResult.rows[0];

        if (!student) {
            return res.status(404).json({ message: "Student not found." });
        }

        const passwordHash = await bcrypt.hash(body.password, 12);

        const result = await query(
            `UPDATE students
             SET password_hash = $1
             WHERE id = $2`,
            [passwordHash, id]
        );

        if (result.rowCount !== 1) {
            return res.status(404).json({ message: "Student not found." });
        }

        return res.status(200).json({
            message: "Student login account provisioned successfully.",
            student: {
                id: student.id,
                usn: student.usn,
                has_portal_account: true
            }
        });
    } catch (error) {
        return next(error);
    }
}

module.exports = {
    listStudents,
    createStudent,
    updateStudent,
    deleteStudent,
    provisionStudentAccount
};
