const RETURN_API_URL = "http://localhost:5000/api/issues";
const returnsList = document.querySelector("#returns-list");
const returnsMessage = document.querySelector("#returns-message");
const searchForm = document.querySelector("#search-form");
const searchInput = document.querySelector("#return-search");
const clearSearchButton = document.querySelector("#clear-search");

async function requestApi(url, options) {
    const token = sessionStorage.getItem("adminToken");
    if (!token) {
        sessionStorage.clear();
        window.location.replace("index.html");
        throw new Error("Please sign in to manage returned books.");
    }

    let response;
    try {
        response = await fetch(url, {
            ...options,
            headers: {
                ...options?.headers,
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

function setReturnsMessage(message, type) {
    returnsMessage.textContent = message;
    returnsMessage.classList.toggle("is-success", type === "success");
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

function createReturnButton(issue) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "return-action";
    button.textContent = "Return";
    button.setAttribute("aria-label", `Return ${issue.book_title} for ${issue.student_name}`);
    button.dataset.issueId = String(issue.id);
    return button;
}

function renderReturns(issues) {
    if (issues.length === 0) {
        const row = document.createElement("tr");
        const cell = document.createElement("td");
        cell.className = "return-table-placeholder";
        cell.colSpan = 8;
        cell.textContent = "No currently issued books found.";
        row.append(cell);
        returnsList.replaceChildren(row);
        return;
    }

    const rows = issues.map((issue) => {
        const row = document.createElement("tr");
        addTextCell(row, issue.id);
        addTextCell(row, issue.student_name, "return-student-cell");
        addTextCell(row, issue.usn, "return-usn-cell");
        addTextCell(row, issue.book_title, "return-book-cell");
        addTextCell(row, issue.isbn, "return-isbn-cell");
        addTextCell(row, issue.issue_date);
        addTextCell(row, issue.due_date);

        const actionCell = document.createElement("td");
        actionCell.append(createReturnButton(issue));
        row.append(actionCell);
        return row;
    });

    returnsList.replaceChildren(...rows);
}

async function loadReturns(search = searchInput.value.trim()) {
    returnsList.innerHTML = '<tr><td class="return-table-placeholder" colspan="8">Loading issued books...</td></tr>';
    const parameters = new URLSearchParams({ status: "issued" });
    if (search) {
        parameters.set("search", search);
    }

    try {
        const result = await requestApi(`${RETURN_API_URL}?${parameters.toString()}`);
        if (!Array.isArray(result?.issues)) {
            throw new Error("The issue service returned an unexpected response.");
        }
        renderReturns(result.issues);
    } catch (error) {
        const row = document.createElement("tr");
        const cell = document.createElement("td");
        cell.className = "return-table-placeholder";
        cell.colSpan = 8;
        cell.textContent = "Issued books couldn't be loaded.";
        row.append(cell);
        returnsList.replaceChildren(row);
        setReturnsMessage(error.message || "Couldn't load issued books. Please try again.", "error");
    }
}

searchForm.addEventListener("submit", (event) => {
    event.preventDefault();
    setReturnsMessage("", "");
    loadReturns();
});

clearSearchButton.addEventListener("click", () => {
    searchInput.value = "";
    setReturnsMessage("", "");
    loadReturns("");
});

returnsList.addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-issue-id]");
    if (!button || !window.confirm("Record this book as returned?")) {
        return;
    }

    button.disabled = true;
    try {
        await requestApi(`${RETURN_API_URL}/${encodeURIComponent(button.dataset.issueId)}/return`, {
            method: "POST"
        });
        setReturnsMessage("Book returned successfully. Availability has been updated.", "success");
        await loadReturns();
    } catch (error) {
        setReturnsMessage(error.message || "Couldn't return the book. Please try again.", "error");
        button.disabled = false;
    }
});

loadReturns();
