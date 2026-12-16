const express = require("express");
const { rateLimit } = require("express-rate-limit");
const { login, studentLogin } = require("../controllers/authController");

const router = express.Router();
const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
        message: "Too many login attempts from this IP. Please try again in 15 minutes."
    }
});

router.post("/login", loginLimiter, login);
router.post("/student-login", loginLimiter, studentLogin);

module.exports = router;
