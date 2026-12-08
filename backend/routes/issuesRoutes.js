const express = require("express");
const requireAdmin = require("../middleware/authMiddleware");
const { listIssues, createIssue, returnIssue } = require("../controllers/issuesController");

const router = express.Router();

router.use(requireAdmin);
router.get("/", listIssues);
router.post("/", createIssue);
router.post("/:id/return", returnIssue);

module.exports = router;
