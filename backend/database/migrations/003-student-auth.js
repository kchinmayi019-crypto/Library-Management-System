function addStudentPasswordHash(db) {
    const columns = new Set(
        db.pragma("table_info(students)").map((column) => column.name)
    );
    if (!columns.has("password_hash")) {
        db.exec("ALTER TABLE students ADD COLUMN password_hash TEXT");
    }
}

module.exports = {
    version: 3,
    name: "003-student-auth",
    up: addStudentPasswordHash
};
