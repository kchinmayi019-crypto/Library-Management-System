const express = require("express");
const { requireRole } = require("../middleware/authMiddleware");
const { getOwnStudentData } = require("../controllers/studentPortalController");
const {
    listAvailableBooks,
    listOwnRequests,
    createStudentRequest
} = require("../controllers/bookRequestsController");

const router = express.Router();

router.use(requireRole("student"));
router.get("/me", getOwnStudentData);
router.get("/catalog", listAvailableBooks);
router.get("/requests", listOwnRequests);
router.post("/requests", createStudentRequest);

module.exports = router;
