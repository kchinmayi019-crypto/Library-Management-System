const jwt = require("jsonwebtoken");

function requireAdmin(req, res, next) {
    const authorization = req.get("authorization") || "";
    const match = authorization.match(/^Bearer\s+([^\s]+)$/i);
    if (!match) {
        return res.status(401).json({ message: "Authentication token required." });
    }

    try {
        const payload = jwt.verify(match[1], process.env.JWT_SECRET, {
            algorithms: ["HS256"]
        });
        if (
            typeof payload === "string" ||
            typeof payload.sub !== "string" ||
            !/^[1-9]\d*$/.test(payload.sub)
        ) {
            return res.status(401).json({ message: "Invalid authentication token." });
        }

        req.adminId = Number(payload.sub);
        return next();
    } catch {
        return res.status(401).json({ message: "Invalid or expired authentication token." });
    }
}

module.exports = requireAdmin;
