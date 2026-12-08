const ADMIN_SESSION_KEY = "admin";
const ANALYTICS_API_URL = "http://localhost:5000/api/analytics/summary";
const storedAdmin = sessionStorage.getItem(ADMIN_SESSION_KEY);
const storedToken = sessionStorage.getItem("adminToken");
const dashboardStatus = document.querySelector("#dashboard-status");
const activityList = document.querySelector("#activity-list");
const activityCount = document.querySelector("#activity-count");
const numberFormatter = new Intl.NumberFormat("en-IN");
const dashboardCurrencyFormatter = new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 0,
    maximumFractionDigits: 2
});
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

    async function requestSummary() {
        let response;
        try {
            response = await fetch(ANALYTICS_API_URL, {
                headers: { Authorization: `Bearer ${storedToken}` }
            });
        } catch {
            throw new Error("Couldn't connect to the library service. Please try again.");
        }

        let result = null;
        try {
            result = await response.json();
        } catch {
            result = null;
        }

        if (response.status === 401) {
            sessionStorage.clear();
            window.location.replace("index.html");
            throw new Error("Your session has expired. Please sign in again.");
        }
        if (!response.ok) {
            throw new Error(result?.message || "Library statistics couldn't be loaded.");
        }
        return result;
    }

    function renderSummary(summary) {
        const currencyFields = new Set(["total_fines_collected", "pending_fine_amount"]);
        const fields = [
            "total_books",
            "total_available_copies",
            "total_registered_students",
            "currently_issued_books",
            "returned_books",
            "overdue_books",
            "total_fines_collected",
            "pending_fine_amount"
        ];

        for (const field of fields) {
            const value = summary[field];
            if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
                throw new Error("The analytics service returned invalid summary data.");
            }
            const element = document.querySelector(`[data-stat="${field}"]`);
            element.textContent = currencyFields.has(field)
                ? dashboardCurrencyFormatter.format(value)
                : numberFormatter.format(value);
        }
    }

    function createActivityIcon(type) {
        const namespace = "http://www.w3.org/2000/svg";
        const svg = document.createElementNS(namespace, "svg");
        svg.setAttribute("viewBox", "0 0 24 24");
        svg.setAttribute("fill", "none");
        const path = document.createElementNS(namespace, "path");
        path.setAttribute(
            "d",
            type === "returned"
                ? "M20 7v5h-5M4.8 9a7.5 7.5 0 0 1 12.6-2L20 9M4 17v-5h5m10.2 3a7.5 7.5 0 0 1-12.6 2L4 15"
                : "M4 5.5c2.8-.7 5.2-.1 8 1.5v13c-2.8-1.6-5.2-2.2-8-1.5v-13ZM20 5.5c-2.8-.7-5.2-.1-8 1.5v13c2.8-1.6 5.2-2.2 8-1.5v-13Z"
        );
        svg.append(path);
        return svg;
    }

    function renderActivities(activities) {
        activityCount.textContent = `${activities.length} update${activities.length === 1 ? "" : "s"}`;
        if (activities.length === 0) {
            const empty = document.createElement("li");
            empty.className = "activity-empty";
            empty.textContent = "No issue or return activity has been recorded yet.";
            activityList.replaceChildren(empty);
            return;
        }

        const items = activities.map((activity) => {
            if (
                !["issued", "returned"].includes(activity.activity_type) ||
                typeof activity.student_name !== "string" ||
                typeof activity.book_title !== "string" ||
                typeof activity.activity_date !== "string"
            ) {
                throw new Error("The analytics service returned invalid activity data.");
            }

            const isReturned = activity.activity_type === "returned";
            const item = document.createElement("li");
            item.className = "activity-item";

            const icon = document.createElement("span");
            icon.className = `activity-icon ${isReturned ? "activity-return" : "activity-borrow"}`;
            icon.setAttribute("aria-hidden", "true");
            icon.append(createActivityIcon(activity.activity_type));

            const copy = document.createElement("div");
            copy.className = "activity-copy";
            const description = document.createElement("p");
            const student = document.createElement("strong");
            student.textContent = activity.student_name;
            const verb = document.createTextNode(isReturned ? " returned " : " borrowed ");
            const book = document.createElement("span");
            book.className = "activity-detail";
            book.textContent = activity.book_title;
            description.append(student, verb, book);

            const meta = document.createElement("span");
            meta.className = "activity-meta";
            meta.textContent = isReturned ? "Book returned" : "Book issued";
            copy.append(description, meta);

            const time = document.createElement("time");
            time.dateTime = activity.activity_date;
            time.textContent = activity.activity_date;
            item.append(icon, copy, time);
            return item;
        });

        activityList.replaceChildren(...items);
    }

    async function loadDashboardData() {
        dashboardStatus.classList.remove("is-error");
        dashboardStatus.textContent = "Loading library statistics...";
        activityCount.textContent = "Loading...";
        try {
            const result = await requestSummary();
            if (!result?.summary || !Array.isArray(result.recent_activities)) {
                throw new Error("The analytics service returned an unexpected response.");
            }
            renderSummary(result.summary);
            renderActivities(result.recent_activities);
            dashboardStatus.textContent = "";
        } catch (error) {
            document.querySelectorAll("[data-stat]").forEach((element) => {
                element.textContent = "—";
            });
            activityCount.textContent = "Unavailable";
            const empty = document.createElement("li");
            empty.className = "activity-empty";
            empty.textContent = "Recent activity couldn't be loaded.";
            activityList.replaceChildren(empty);
            dashboardStatus.classList.add("is-error");
            dashboardStatus.textContent =
                error.message || "Library statistics couldn't be loaded. Please try again.";
        }
    }

    if (dashboardStatus && activityList && activityCount) {
        loadDashboardData();
    }
}
