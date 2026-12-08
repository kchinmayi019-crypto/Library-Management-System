const ADMIN_SESSION_KEY = "admin";
const storedAdmin = sessionStorage.getItem(ADMIN_SESSION_KEY);
const storedToken = sessionStorage.getItem("adminToken");
let admin = null;

if (storedAdmin) {
    try {
        admin = JSON.parse(storedAdmin);
    } catch {
        admin = null;
    }
}

if (
    !admin ||
    !storedToken ||
    typeof admin.id !== "number" ||
    typeof admin.name !== "string" ||
    !admin.name.trim() ||
    typeof admin.email !== "string"
) {
    sessionStorage.clear();
    window.location.replace("index.html");
} else {
    const adminName = document.querySelector("#admin-name");
    const adminAvatar = document.querySelector("#admin-avatar");
    const logoutLink = document.querySelector("#logout-link");
    const initials = admin.name
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((part) => part.charAt(0))
        .join("")
        .toUpperCase();

    adminName.textContent = admin.name;
    adminAvatar.textContent = initials;

    logoutLink.addEventListener("click", (event) => {
        event.preventDefault();
        sessionStorage.clear();
        window.location.replace("index.html");
    });
}
