const express = require("express");
const requireAdmin = require("../middleware/authMiddleware");
const {
    listFines,
    recordFinePayment,
    listFinePayments
} = require("../controllers/finesController");

const router = express.Router();

router.use(requireAdmin);
router.get("/", listFines);
router.get("/:fineId/payments", listFinePayments);
router.post("/:fineId/payments", recordFinePayment);

module.exports = router;
