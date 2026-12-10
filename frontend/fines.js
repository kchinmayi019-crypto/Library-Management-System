const FINES_API_URL = window.apiUrl("/fines");
const finesList = document.querySelector("#fines-list");
const finesMessage = document.querySelector("#fines-message");
const searchForm = document.querySelector("#search-form");
const searchInput = document.querySelector("#fine-search");
const clearSearchButton = document.querySelector("#clear-search");
const paymentDialog = document.querySelector("#payment-dialog");
const paymentForm = document.querySelector("#payment-form");
const paymentSummary = document.querySelector("#payment-summary");
const paymentBalance = document.querySelector("#payment-balance");
const paymentAmount = document.querySelector("#payment-amount");
const paymentMessage = document.querySelector("#payment-message");
const paymentSubmit = document.querySelector("#payment-submit");
const historyDialog = document.querySelector("#history-dialog");
const historySummary = document.querySelector("#history-summary");
const historyList = document.querySelector("#payment-history");
const historyMessage = document.querySelector("#history-message");
const finesById = new Map();
const currencyFormatter = new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR"
});
let activeFineId = null;

function getPaymentIdempotencyKey(fineId, amount) {
    const storageKey = `finePaymentAttempt:${fineId}`;
    const savedAttempt = sessionStorage.getItem(storageKey);
    if (savedAttempt) {
        const parsedAttempt = JSON.parse(savedAttempt);
        if (parsedAttempt.amount === amount && typeof parsedAttempt.key === "string") {
            return parsedAttempt.key;
        }
    }

    if (!window.crypto || typeof window.crypto.randomUUID !== "function") {
        throw new Error("Secure payment retry protection is unavailable in this browser.");
    }

    const key = window.crypto.randomUUID();
    sessionStorage.setItem(storageKey, JSON.stringify({ amount, key }));
    return key;
}

async function requestApi(url, options = {}) {
    const token = sessionStorage.getItem("adminToken");
    if (!token) {
        sessionStorage.clear();
        window.location.replace("index.html");
        throw new Error("Please sign in to manage fines.");
    }

    let response;
    try {
        response = await fetch(url, {
            ...options,
            headers: {
                ...(options.headers || {}),
                ...(options.body ? { "Content-Type": "application/json" } : {}),
                Authorization: `Bearer ${token}`
            }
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
        throw new Error(result?.message || "The request couldn't be completed. Please try again.");
    }
    return result;
}

function setFinesMessage(message, type) {
    finesMessage.textContent = message;
    finesMessage.classList.toggle("is-success", type === "success");
}

function addTextCell(row, value, className) {
    const cell = document.createElement("td");
    if (className) {
        cell.className = className;
    }
    cell.textContent = value === null || value === undefined || value === "" ? "—" : String(value);
    row.append(cell);
    return cell;
}

function addActionButton(container, fine, action, label, disabled = false) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "fine-action";
    button.textContent = label;
    button.dataset.fineId = String(fine.id);
    button.dataset.action = action;
    button.disabled = disabled;
    container.append(button);
}

function renderFines(fines) {
    finesById.clear();
    for (const fine of fines) {
        finesById.set(String(fine.id), fine);
    }

    if (fines.length === 0) {
        const row = document.createElement("tr");
        const cell = document.createElement("td");
        cell.className = "fine-table-placeholder";
        cell.colSpan = 11;
        cell.textContent = "No overdue fine records found.";
        row.append(cell);
        finesList.replaceChildren(row);
        return;
    }

    const rows = fines.map((fine) => {
        const row = document.createElement("tr");
        addTextCell(row, fine.student_name, "fine-student-cell");
        addTextCell(row, fine.usn, "fine-usn-cell");
        addTextCell(row, fine.book_title, "fine-book-cell");
        addTextCell(row, fine.due_date);
        addTextCell(row, fine.return_date);
        addTextCell(row, fine.overdue_days);
        addTextCell(row, currencyFormatter.format(fine.total_fine), "fine-amount-cell");
        addTextCell(row, currencyFormatter.format(fine.amount_paid), "fine-amount-cell");
        addTextCell(row, currencyFormatter.format(fine.balance), "fine-amount-cell");

        const statusCell = document.createElement("td");
        const status = document.createElement("span");
        status.className = `fine-status fine-status--${fine.payment_status === "Paid" ? "paid" : "pending"}`;
        status.textContent = fine.payment_status;
        statusCell.append(status);
        row.append(statusCell);

        const actionsCell = document.createElement("td");
        const actions = document.createElement("div");
        actions.className = "fine-actions";
        addActionButton(actions, fine, "pay", "Pay", fine.balance <= 0);
        addActionButton(actions, fine, "history", "History");
        actionsCell.append(actions);
        row.append(actionsCell);
        return row;
    });

    finesList.replaceChildren(...rows);
}

async function loadFines(search = searchInput.value.trim()) {
    finesList.innerHTML = '<tr><td class="fine-table-placeholder" colspan="11">Loading fine records...</td></tr>';
    const parameters = new URLSearchParams();
    if (search) {
        parameters.set("search", search);
    }
    const query = parameters.toString();

    try {
        const result = await requestApi(`${FINES_API_URL}${query ? `?${query}` : ""}`);
        if (!Array.isArray(result?.fines)) {
            throw new Error("The fine service returned an unexpected response.");
        }
        renderFines(result.fines);
    } catch (error) {
        const row = document.createElement("tr");
        const cell = document.createElement("td");
        cell.className = "fine-table-placeholder";
        cell.colSpan = 11;
        cell.textContent = "Fine records couldn't be loaded.";
        row.append(cell);
        finesList.replaceChildren(row);
        setFinesMessage(error.message || "Couldn't load fine records. Please try again.", "error");
    }
}

function openPaymentDialog(fine) {
    activeFineId = fine.id;
    paymentSummary.textContent = `${fine.student_name} · ${fine.book_title}`;
    paymentBalance.textContent = currencyFormatter.format(fine.balance);
    paymentAmount.value = "";
    paymentAmount.max = Number(fine.balance).toFixed(2);
    paymentMessage.textContent = "";
    paymentSubmit.disabled = false;
    paymentDialog.showModal();
    paymentAmount.focus();
}

async function openHistoryDialog(fine) {
    historySummary.textContent = `${fine.student_name} · ${fine.book_title}`;
    historyMessage.textContent = "";
    const loadingRow = document.createElement("tr");
    const loadingCell = document.createElement("td");
    loadingCell.colSpan = 2;
    loadingCell.className = "history-placeholder";
    loadingCell.textContent = "Loading payment history...";
    loadingRow.append(loadingCell);
    historyList.replaceChildren(loadingRow);
    historyDialog.showModal();

    try {
        const result = await requestApi(
            `${FINES_API_URL}/${encodeURIComponent(fine.id)}/payments`
        );
        if (!Array.isArray(result?.payments)) {
            throw new Error("The payment service returned an unexpected response.");
        }
        if (result.payments.length === 0) {
            const row = document.createElement("tr");
            const cell = document.createElement("td");
            cell.colSpan = 2;
            cell.className = "history-placeholder";
            cell.textContent = "No payments have been recorded.";
            row.append(cell);
            historyList.replaceChildren(row);
            return;
        }

        const rows = result.payments.map((payment) => {
            const row = document.createElement("tr");
            addTextCell(row, payment.paid_at);
            addTextCell(row, currencyFormatter.format(payment.amount));
            return row;
        });
        historyList.replaceChildren(...rows);
    } catch (error) {
        historyMessage.textContent = error.message || "Couldn't load payment history.";
    }
}

searchForm.addEventListener("submit", (event) => {
    event.preventDefault();
    setFinesMessage("", "");
    loadFines();
});

clearSearchButton.addEventListener("click", () => {
    searchInput.value = "";
    setFinesMessage("", "");
    loadFines("");
});

finesList.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-fine-id]");
    if (!button) {
        return;
    }

    const fine = finesById.get(button.dataset.fineId);
    if (!fine) {
        return;
    }
    if (button.dataset.action === "pay") {
        openPaymentDialog(fine);
    } else if (button.dataset.action === "history") {
        openHistoryDialog(fine);
    }
});

paymentForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!paymentForm.reportValidity() || activeFineId === null) {
        return;
    }

    paymentSubmit.disabled = true;
    paymentMessage.textContent = "";
    const amount = Number(paymentAmount.value).toFixed(2);
    try {
        const idempotencyKey = getPaymentIdempotencyKey(activeFineId, amount);
        await requestApi(
            `${FINES_API_URL}/${encodeURIComponent(activeFineId)}/payments`,
            {
                method: "POST",
                headers: { "Idempotency-Key": idempotencyKey },
                body: JSON.stringify({ amount })
            }
        );
        sessionStorage.removeItem(`finePaymentAttempt:${activeFineId}`);
        paymentDialog.close();
        setFinesMessage("Payment recorded successfully.", "success");
        await loadFines();
    } catch (error) {
        paymentMessage.textContent = error.message || "Couldn't record the payment.";
    } finally {
        paymentSubmit.disabled = false;
    }
});

document.querySelectorAll("[data-close-dialog]").forEach((button) => {
    button.addEventListener("click", () => button.closest("dialog").close());
});

loadFines();
