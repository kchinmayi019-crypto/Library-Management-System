const express = require("express");
const requireAdmin = require("../middleware/authMiddleware");
const {
    getDashboardSummary,
    getReports
} = require("../controllers/analyticsController");

const router = express.Router();

router.use(requireAdmin);
router.get("/summary", getDashboardSummary);
router.get("/reports", getReports);

module.exports = router;
