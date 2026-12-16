const express = require("express");
const requireAdmin = require("../middleware/authMiddleware");
const {
    listStudents,
    createStudent,
    updateStudent,
    deleteStudent,
    provisionStudentAccount
} = require("../controllers/studentsController");

const router = express.Router();

router.use(requireAdmin);
router.get("/", listStudents);
router.post("/", createStudent);
router.put("/:id", updateStudent);
router.put("/:id/account", provisionStudentAccount);
router.delete("/:id", deleteStudent);

module.exports = router;
