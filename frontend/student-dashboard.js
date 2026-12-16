const STUDENT_PORTAL_URL = window.apiUrl("/student/me");
const STUDENT_CATALOG_URL = window.apiUrl("/student/catalog");
const STUDENT_REQUESTS_URL = window.apiUrl("/student/requests");
const studentToken = sessionStorage.getItem("studentToken");
const studentStatus = document.querySelector("#student-dashboard-status");
const catalogList = document.querySelector("#catalog-list");
const catalogMessage = document.querySelector("#catalog-message");
const catalogSearchForm = document.querySelector("#catalog-search-form");
const catalogSearchInput = document.querySelector("#catalog-search-input");
const studentRequestsList = document.querySelector("#student-requests-list");
const currencyFormatter = new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
});

function logoutStudent() {
    sessionStorage.removeItem("studentToken");
    window.location.replace("index.html");
}

document.querySelector("#student-logout-link").addEventListener("click", (event) => {
    event.preventDefault();
    logoutStudent();
});

function showStudentError(message) {
    studentStatus.classList.add("is-error");
    studentStatus.textContent = message;
}

function showCatalogMessage(message, type = "") {
    catalogMessage.textContent = message;
    catalogMessage.classList.toggle("is-success", type === "success");
    catalogMessage.classList.toggle("is-error", type === "error");
}

function displayValue(value) {
    return typeof value === "string" && value.trim() ? value : "—";
}

function formatDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(value)) {
        return "—";
    }

    const date = new Date(`${value.slice(0, 10)}T00:00:00Z`);
    return Number.isNaN(date.getTime())
        ? "—"
        : new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "UTC" }).format(date);
}

function dateKeyToday() {
    return new Date().toISOString().slice(0, 10);
}

function createTextCell(value, className) {
    const cell = document.createElement("td");
    if (className) {
        cell.className = className;
    }
    cell.textContent = value;
    return cell;
}

function showEmptyTableRow(target, message, columnCount) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.className = "student-empty-cell";
    cell.colSpan = columnCount;
    cell.textContent = message;
    row.append(cell);
    target.replaceChildren(row);
}

function setProfile(student) {
    const fullName = displayValue(student.name);
    const usn = displayValue(student.usn);
    document.querySelector("#student-name").textContent = fullName;
    document.querySelector("#student-usn-label").textContent = usn;
    document.querySelector("#student-avatar").textContent = fullName
        .split(/\s+/)
        .slice(0, 2)
        .map((part) => part.charAt(0))
        .join("")
        .toUpperCase() || "S";

    document.querySelector("#profile-name").textContent = fullName;
    document.querySelector("#profile-usn").textContent = usn;
    document.querySelector("#profile-email").textContent = displayValue(student.email);
    document.querySelector("#profile-phone").textContent = displayValue(student.phone);
    document.querySelector("#profile-department").textContent = displayValue(student.department);
    document.querySelector("#profile-created").textContent = formatDate(student.created_at);
}

function getLoanStatus(issue, today) {
    if (issue.status === "issued" && typeof issue.due_date === "string" && issue.due_date < today) {
        return { label: "Overdue", className: "is-overdue" };
    }
    if (issue.status === "issued") {
        return { label: "Currently issued", className: "is-issued" };
    }
    if (issue.status === "returned") {
        return { label: "Returned", className: "is-returned" };
    }
    return { label: displayValue(issue.status), className: "" };
}

function renderActiveLoans(issues) {
    const target = document.querySelector("#active-loans-list");
    const activeLoans = issues.filter((issue) => issue.status === "issued");
    const today = dateKeyToday();
    document.querySelector("#active-loan-count").textContent = String(activeLoans.length);
    document.querySelector("#overdue-loan-count").textContent = String(
        activeLoans.filter(
            (issue) => typeof issue.due_date === "string" && issue.due_date < today
        ).length
    );
    document.querySelector("#active-loan-label").textContent =
        `${activeLoans.length} book${activeLoans.length === 1 ? "" : "s"}`;

    if (activeLoans.length === 0) {
        showEmptyTableRow(target, "You don't have any books checked out right now.", 5);
        return;
    }

    const rows = activeLoans.map((issue) => {
        const row = document.createElement("tr");
        const status = getLoanStatus(issue, today);
        const statusCell = createTextCell(status.label, `loan-status ${status.className}`);
        row.append(
            createTextCell(displayValue(issue.book_title), "student-book-title"),
            createTextCell(displayValue(issue.author)),
            createTextCell(formatDate(issue.issue_date)),
            createTextCell(formatDate(issue.due_date), status.className === "is-overdue" ? "overdue-date" : ""),
            statusCell
        );
        return row;
    });
    target.replaceChildren(...rows);
}

function renderLoanHistory(issues) {
    const target = document.querySelector("#loan-history-list");
    const history = issues.filter((issue) => issue.status !== "issued");
    document.querySelector("#history-count").textContent =
        `${history.length} record${history.length === 1 ? "" : "s"}`;

    if (history.length === 0) {
        showEmptyTableRow(target, "Your returned-book history will appear here.", 5);
        return;
    }

    const today = dateKeyToday();
    const rows = history.map((issue) => {
        const row = document.createElement("tr");
        const status = getLoanStatus(issue, today);
        row.append(
            createTextCell(displayValue(issue.book_title), "student-book-title"),
            createTextCell(formatDate(issue.issue_date)),
            createTextCell(formatDate(issue.due_date)),
            createTextCell(formatDate(issue.return_date)),
            createTextCell(status.label, `loan-status ${status.className}`)
        );
        return row;
    });
    target.replaceChildren(...rows);
}

function createFineCard(fine) {
    const card = document.createElement("article");
    card.className = "student-fine-card";

    const heading = document.createElement("div");
    heading.className = "student-fine-heading";
    const title = document.createElement("h3");
    title.textContent = displayValue(fine.book_title);
    const paymentStatus = document.createElement("span");
    paymentStatus.className =
        fine.payment_status === "Paid" ? "fine-status is-paid" : "fine-status is-pending";
    paymentStatus.textContent = displayValue(fine.payment_status);
    heading.append(title, paymentStatus);

    const details = document.createElement("dl");
    details.className = "student-fine-details";
    const values = [
        ["Due date", formatDate(fine.due_date)],
        ["Overdue days", Number.isFinite(fine.overdue_days) ? String(fine.overdue_days) : "—"],
        ["Total fine", currencyFormatter.format(fine.total_fine)],
        ["Paid", currencyFormatter.format(fine.amount_paid)],
        ["Balance", currencyFormatter.format(fine.balance)]
    ];
    for (const [label, value] of values) {
        const item = document.createElement("div");
        const term = document.createElement("dt");
        term.textContent = label;
        const description = document.createElement("dd");
        description.textContent = value;
        item.append(term, description);
        details.append(item);
    }

    const paymentsHeading = document.createElement("h4");
    paymentsHeading.className = "student-payments-heading";
    paymentsHeading.textContent = "Payments";
    const payments = document.createElement("ul");
    payments.className = "student-payment-list";
    if (!Array.isArray(fine.payments) || fine.payments.length === 0) {
        const empty = document.createElement("li");
        empty.textContent = "No payments recorded for this fine.";
        payments.append(empty);
    } else {
        for (const payment of fine.payments) {
            const item = document.createElement("li");
            const amount = Number.isFinite(payment.amount)
                ? currencyFormatter.format(payment.amount)
                : "—";
            item.textContent = `${amount} · ${formatDate(payment.paid_at)}`;
            payments.append(item);
        }
    }

    card.append(heading, details, paymentsHeading, payments);
    return card;
}

function renderFines(fines) {
    const target = document.querySelector("#student-fines-list");
    const balance = fines.reduce(
        (total, fine) => total + (Number.isFinite(fine.balance) ? fine.balance : 0),
        0
    );
    const paymentCount = fines.reduce(
        (total, fine) => total + (Array.isArray(fine.payments) ? fine.payments.length : 0),
        0
    );
    document.querySelector("#fine-balance-total").textContent = currencyFormatter.format(balance);
    document.querySelector("#payment-count").textContent = String(paymentCount);
    document.querySelector("#fine-count").textContent =
        `${fines.length} record${fines.length === 1 ? "" : "s"}`;

    if (fines.length === 0) {
        const empty = document.createElement("p");
        empty.className = "activity-empty";
        empty.textContent = "You have no fine records.";
        target.replaceChildren(empty);
        return;
    }

    target.replaceChildren(...fines.map(createFineCard));
}

function validateStudentData(result) {
    if (
        !result ||
        !result.student ||
        typeof result.student.id !== "number" ||
        typeof result.student.name !== "string" ||
        typeof result.student.usn !== "string" ||
        !Array.isArray(result.issues) ||
        !Array.isArray(result.fines)
    ) {
        throw new Error("Your library account returned an unexpected response.");
    }
}

async function requestStudentApi(url, options = {}) {
    let response;
    try {
        response = await fetch(url, {
            ...options,
            headers: {
                ...options.headers,
                Authorization: `Bearer ${studentToken}`
            }
        });
    } catch {
        throw new Error("Couldn't connect to the library service. Please try again.");
    }

    if (response.status === 401) {
        logoutStudent();
        throw new Error("Your session has expired. Please sign in again.");
    }

    let result = null;
    try {
        result = await response.json();
    } catch {
        result = null;
    }
    if (!response.ok) {
        throw new Error(
            typeof result?.message === "string"
                ? result.message
                : "The request couldn't be completed. Please try again."
        );
    }
    return result;
}

function createBookCard(book) {
    const card = document.createElement("article");
    card.className = "catalog-book-card";

    const bookInfo = document.createElement("div");
    bookInfo.className = "catalog-book-info";
    const title = document.createElement("h3");
    title.textContent = displayValue(book.title);
    const author = document.createElement("p");
    author.textContent = displayValue(book.author);
    const category = document.createElement("span");
    category.className = "catalog-category";
    category.textContent = displayValue(book.category);
    bookInfo.append(title, author, category);

    const footer = document.createElement("div");
    footer.className = "catalog-book-footer";
    const quantity = document.createElement("span");
    quantity.className = "catalog-quantity";
    quantity.textContent = `${book.available_copies} available`;
    const button = document.createElement("button");
    button.className = "catalog-action request-book-button";
    button.type = "button";
    button.textContent = "Request book";
    button.dataset.bookId = String(book.id);
    button.setAttribute("aria-label", `Request ${book.title}`);
    footer.append(quantity, button);
    card.append(bookInfo, footer);
    return card;
}

async function loadBookCatalogue(search = catalogSearchInput.value.trim()) {
    catalogList.setAttribute("aria-busy", "true");
    const query = search ? `?search=${encodeURIComponent(search)}` : "";
    try {
        const result = await requestStudentApi(`${STUDENT_CATALOG_URL}${query}`);
        if (!result || !Array.isArray(result.books)) {
            throw new Error("The book catalogue returned an unexpected response.");
        }
        const availableBooks = result.books.filter(
            (book) =>
                Number.isSafeInteger(book.id) &&
                typeof book.title === "string" &&
                typeof book.author === "string" &&
                typeof book.category === "string" &&
                Number.isInteger(book.available_copies) &&
                book.available_copies > 0
        );
        document.querySelector("#catalog-count").textContent =
            `${availableBooks.length} available book${availableBooks.length === 1 ? "" : "s"}`;
        if (availableBooks.length === 0) {
            const empty = document.createElement("p");
            empty.className = "activity-empty";
            empty.textContent = search
                ? "No available books match your search."
                : "There are no books available to request right now.";
            catalogList.replaceChildren(empty);
        } else {
            catalogList.replaceChildren(...availableBooks.map(createBookCard));
        }
    } catch (error) {
        const message = document.createElement("p");
        message.className = "activity-empty";
        message.textContent = "The available books couldn't be loaded.";
        catalogList.replaceChildren(message);
        showCatalogMessage(error.message || "Couldn't load the catalogue. Please try again.", "error");
    } finally {
        catalogList.removeAttribute("aria-busy");
    }
}

async function loadStudentRequests() {
    try {
        const result = await requestStudentApi(STUDENT_REQUESTS_URL);
        if (!result || !Array.isArray(result.requests)) {
            throw new Error("Your request history returned an unexpected response.");
        }
        document.querySelector("#requests-count").textContent =
            `${result.requests.length} request${result.requests.length === 1 ? "" : "s"}`;
        if (result.requests.length === 0) {
            showEmptyTableRow(studentRequestsList, "You haven't requested any books yet.", 5);
            return;
        }

        const rows = result.requests.map((request) => {
            const row = document.createElement("tr");
            const statusClass =
                request.status === "Approved"
                    ? "is-approved"
                    : request.status === "Rejected"
                      ? "is-rejected"
                      : "is-pending";
            row.append(
                createTextCell(displayValue(request.book_title), "student-book-title"),
                createTextCell(displayValue(request.author)),
                createTextCell(displayValue(request.category)),
                createTextCell(formatDate(request.request_date)),
                createTextCell(displayValue(request.status), `request-status ${statusClass}`)
            );
            return row;
        });
        studentRequestsList.replaceChildren(...rows);
    } catch (error) {
        document.querySelector("#requests-count").textContent = "Unavailable";
        showEmptyTableRow(studentRequestsList, "Your request history couldn't be loaded.", 5);
        showCatalogMessage(error.message || "Couldn't load your requests. Please try again.", "error");
    }
}

async function submitBookRequest(bookId, button) {
    button.disabled = true;
    button.textContent = "Sending...";
    showCatalogMessage("");
    try {
        await requestStudentApi(STUDENT_REQUESTS_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ book_id: bookId })
        });
        showCatalogMessage("Your book request was sent to the library team.", "success");
        await Promise.all([loadBookCatalogue(), loadStudentRequests()]);
    } catch (error) {
        showCatalogMessage(
            error.message || "Couldn't send your request. Please try again.",
            "error"
        );
        button.disabled = false;
        button.textContent = "Request book";
    }
}

catalogSearchForm.addEventListener("submit", (event) => {
    event.preventDefault();
    showCatalogMessage("");
    loadBookCatalogue();
});

document.querySelector("#catalog-clear").addEventListener("click", () => {
    catalogSearchInput.value = "";
    showCatalogMessage("");
    loadBookCatalogue("");
});

catalogList.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-book-id]");
    if (!button || button.disabled || !/^[1-9]\d*$/.test(button.dataset.bookId)) {
        return;
    }
    submitBookRequest(Number(button.dataset.bookId), button);
});

async function loadStudentAccount() {
    if (!studentToken) {
        logoutStudent();
        return;
    }

    studentStatus.classList.remove("is-error");
    studentStatus.textContent = "Loading your library account...";
    try {
        const response = await fetch(STUDENT_PORTAL_URL, {
            headers: { Authorization: `Bearer ${studentToken}` }
        });
        if (response.status === 401) {
            logoutStudent();
            return;
        }

        if (!response.ok) {
            throw new Error(
                response.status === 404
                    ? "Your library account wasn't found. Please contact the library administrator."
                    : "Your library account couldn't be loaded. Please try again."
            );
        }

        let result;
        try {
            result = await response.json();
        } catch {
            throw new Error("Your library account couldn't be loaded. Please try again.");
        }

        validateStudentData(result);
        setProfile(result.student);
        renderActiveLoans(result.issues);
        renderLoanHistory(result.issues);
        renderFines(result.fines);
        studentStatus.textContent = "";
        await Promise.all([loadBookCatalogue(), loadStudentRequests()]);
    } catch (error) {
        showStudentError(error.message || "Your library account couldn't be loaded. Please try again.");
    }
}

loadStudentAccount();
