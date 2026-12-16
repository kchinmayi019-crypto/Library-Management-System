const db = require("../database/connection").getDatabase();
const bcrypt = require("bcryptjs");

const STUDENT_COLUMNS = "id, usn, name, email, phone, department, created_at";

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
    if (!/^\+?[\d().\s-]+$/.test(student.phone) || phoneDigits.length < 7 || phoneDigits.length > 15) {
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
    return error.code === "SQLITE_CONSTRAINT_UNIQUE";
}

function isForeignKeyConstraint(error) {
    return (
        error.code === "SQLITE_CONSTRAINT_FOREIGNKEY" ||
        (error.code === "SQLITE_CONSTRAINT_TRIGGER" &&
            error.message === "FOREIGN KEY constraint failed")
    );
}

function listStudents(req, res, next) {
    try {
        const search = req.query.search;
        if (search !== undefined && typeof search !== "string") {
            return res.status(400).json({ message: "search must be a single text value." });
        }

        const term = search ? `%${search.trim()}%` : "";
        const students = term
            ? db
                  .prepare(
                      `SELECT ${STUDENT_COLUMNS}
                       FROM students
                       WHERE usn LIKE ? COLLATE NOCASE
                          OR name LIKE ? COLLATE NOCASE
                          OR department LIKE ? COLLATE NOCASE
                       ORDER BY id DESC`
                  )
                  .all(term, term, term)
            : db
                  .prepare(`SELECT ${STUDENT_COLUMNS} FROM students ORDER BY id DESC`)
                  .all();

        return res.status(200).json({ students });
    } catch (error) {
        return next(error);
    }
}

function createStudent(req, res, next) {
    const validation = validateStudentInput(req.body);
    if (validation.error) {
        return res.status(400).json({ message: validation.error });
    }

    const { student } = validation;
    try {
        const duplicate = db
            .prepare("SELECT id FROM students WHERE usn = ? COLLATE NOCASE")
            .get(student.usn);
        if (duplicate) {
            return res.status(409).json({ message: "A student with that USN already exists." });
        }

        const result = db
            .prepare(
                `INSERT INTO students (usn, name, email, phone, department)
                 VALUES (?, ?, ?, ?, ?)`
            )
            .run(
                student.usn,
                student.name,
                student.email,
                student.phone,
                student.department
            );
        const createdStudent = db
            .prepare(`SELECT ${STUDENT_COLUMNS} FROM students WHERE id = ?`)
            .get(result.lastInsertRowid);

        return res.status(201).json({ student: createdStudent });
    } catch (error) {
        if (isUniqueConstraint(error)) {
            return res.status(409).json({ message: "A student with that USN already exists." });
        }
        return next(error);
    }
}

function updateStudent(req, res, next) {
    const id = parseStudentId(req.params.id);
    if (id === null) {
        return res.status(400).json({ message: "Student ID must be a positive whole number." });
    }

    const validation = validateStudentInput(req.body);
    if (validation.error) {
        return res.status(400).json({ message: validation.error });
    }

    const { student } = validation;
    try {
        const existingStudent = db.prepare("SELECT id FROM students WHERE id = ?").get(id);
        if (!existingStudent) {
            return res.status(404).json({ message: "Student not found." });
        }

        const duplicate = db
            .prepare("SELECT id FROM students WHERE usn = ? COLLATE NOCASE AND id <> ?")
            .get(student.usn, id);
        if (duplicate) {
            return res.status(409).json({ message: "A student with that USN already exists." });
        }

        db.prepare(
            `UPDATE students
             SET usn = ?, name = ?, email = ?, phone = ?, department = ?
             WHERE id = ?`
        ).run(
            student.usn,
            student.name,
            student.email,
            student.phone,
            student.department,
            id
        );
        const updatedStudent = db
            .prepare(`SELECT ${STUDENT_COLUMNS} FROM students WHERE id = ?`)
            .get(id);

        return res.status(200).json({ student: updatedStudent });
    } catch (error) {
        if (isUniqueConstraint(error)) {
            return res.status(409).json({ message: "A student with that USN already exists." });
        }
        return next(error);
    }
}

function deleteStudent(req, res, next) {
    const id = parseStudentId(req.params.id);
    if (id === null) {
        return res.status(400).json({ message: "Student ID must be a positive whole number." });
    }

    try {
        const result = db.prepare("DELETE FROM students WHERE id = ?").run(id);
        if (result.changes === 0) {
            return res.status(404).json({ message: "Student not found." });
        }

        return res.status(200).json({ message: "Student deleted successfully." });
    } catch (error) {
        if (isForeignKeyConstraint(error)) {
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
        return res.status(400).json({ message: "Student ID must be a positive whole number." });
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
        const student = db
            .prepare("SELECT id, usn FROM students WHERE id = ?")
            .get(id);
        if (!student) {
            return res.status(404).json({ message: "Student not found." });
        }

        const passwordHash = await bcrypt.hash(body.password, 12);
        const result = db
            .prepare("UPDATE students SET password_hash = ? WHERE id = ?")
            .run(passwordHash, id);
        if (result.changes !== 1) {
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
