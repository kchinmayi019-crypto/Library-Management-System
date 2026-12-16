const jwt = require("jsonwebtoken");

function createRoleGuard(requiredRole, allowLegacyAdmin = false) {
    return function roleGuard(req, res, next) {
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

            const hasRoleClaim = Object.prototype.hasOwnProperty.call(payload, "role");
            if (
                (hasRoleClaim && payload.role !== requiredRole) ||
                (!hasRoleClaim && !allowLegacyAdmin)
            ) {
                return res.status(403).json({ message: "Insufficient permissions." });
            }

            const id = Number(payload.sub);
            req.auth = { id, role: requiredRole };
            if (requiredRole === "admin") {
                req.adminId = id;
            }
            return next();
        } catch {
            return res.status(401).json({ message: "Invalid or expired authentication token." });
        }
    };
}

function requireRole(role) {
    if (typeof role !== "string" || !/^[a-z][a-z-]{0,31}$/.test(role)) {
        throw new Error("A valid authorization role is required.");
    }
    return createRoleGuard(role);
}

const requireAdmin = createRoleGuard("admin", true);

module.exports = requireAdmin;
module.exports.requireRole = requireRole;
