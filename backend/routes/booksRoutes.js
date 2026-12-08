const express = require("express");
const requireAdmin = require("../middleware/authMiddleware");
const {
    listBooks,
    createBook,
    updateBook,
    deleteBook
} = require("../controllers/booksController");

const router = express.Router();

router.use(requireAdmin);
router.get("/", listBooks);
router.post("/", createBook);
router.put("/:id", updateBook);
router.delete("/:id", deleteBook);

module.exports = router;
