const express = require("express");
const requireAdmin = require("../middleware/authMiddleware");
const { listIssues, createIssue } = require("../controllers/issuesController");

const router = express.Router();

router.use(requireAdmin);
router.get("/", listIssues);
router.post("/", createIssue);

module.exports = router;
