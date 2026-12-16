const express = require("express");
const requireAdmin = require("../middleware/authMiddleware");
const {
    listAllRequests,
    processRequest
} = require("../controllers/bookRequestsController");

const router = express.Router();

router.use(requireAdmin);
router.get("/", listAllRequests);
router.put("/:id", processRequest);

module.exports = router;
