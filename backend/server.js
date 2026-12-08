const path = require("path");
require("dotenv").config({ path: path.join(__dirname, ".env") });

if (!process.env.JWT_SECRET) {
    throw new Error("JWT_SECRET must be set in backend/.env.");
}

require("./database/init");
const express = require("express");
const cors = require("cors");

const app = express();

app.use(cors());
app.use(express.json());
app.use("/api/auth", require("./routes/authRoutes"));
app.use("/api/books", require("./routes/booksRoutes"));
app.use("/api/students", require("./routes/studentsRoutes"));
app.use("/api/issues", require("./routes/issuesRoutes"));
app.use("/api/fines", require("./routes/finesRoutes"));
app.use("/api/analytics", require("./routes/analyticsRoutes"));

app.get("/", (req, res) => {
    res.send("Library Management System Backend is running!");
});

const PORT = 5000;

app.listen(PORT, () => {
    console.log(`Server is running on port ${PORT}`);
});
