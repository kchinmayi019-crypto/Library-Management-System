const BOOKS_API_URL = "http://localhost:5000/api/books";
const STUDENTS_API_URL = "http://localhost:5000/api/students";
const ISSUES_API_URL = "http://localhost:5000/api/issues";
const issueForm = document.querySelector("#issue-form");
const studentSelect = document.querySelector("#issue-student");
const bookSelect = document.querySelector("#issue-book");
const issueFormMessage = document.querySelector("#issue-form-message");
const createIssueButton = document.querySelector("#create-issue");
const issueDateLabel = document.querySelector("#issue-date");
const dueDateLabel = document.querySelector("#due-date");
const issuesList = document.querySelector("#issues-list");
const issuesMessage = document.querySelector("#issues-message");
const searchForm = document.querySelector("#search-form");
const searchInput = document.querySelector("#issue-search");
const clearSearchButton = document.querySelector("#clear-search");

function getDateLabels() {
    const issueDate = new Date().toISOString().slice(0, 10);
    const dueDate = new Date(`${issueDate}T00:00:00.000Z`);
    dueDate.setUTCDate(dueDate.getUTCDate() + 14);
    return { issueDate, dueDate: dueDate.toISOString().slice(0, 10) };
}

const dateLabels = getDateLabels();
issueDateLabel.textContent = dateLabels.issueDate;
dueDateLabel.textContent = dateLabels.dueDate;

async function requestApi(url, options) {
    const token = sessionStorage.getItem("adminToken");
    if (!token) {
        sessionStorage.clear();
        window.location.replace("index.html");
        throw new Error("Please sign in to manage issue records.");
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

function setIssueFormMessage(message, type) {
    issueFormMessage.textContent = message;
    issueFormMessage.classList.toggle("is-success", type === "success");
}

function setIssuesMessage(message, type) {
    issuesMessage.textContent = message;
    issuesMessage.classList.toggle("is-success", type === "success");
}

function setSelectOptions(select, placeholder, options) {
    const placeholderOption = document.createElement("option");
    placeholderOption.value = "";
    placeholderOption.textContent = placeholder;
    select.replaceChildren(placeholderOption);

    for (const option of options) {
        const item = document.createElement("option");
        item.value = String(option.value);
        item.textContent = option.label;
        select.append(item);
    }
}

async function loadIssueOptions() {
    studentSelect.disabled = true;
    bookSelect.disabled = true;
    createIssueButton.disabled = true;

    try {
        const [studentsResult, booksResult] = await Promise.all([
            requestApi(STUDENTS_API_URL),
            requestApi(BOOKS_API_URL)
        ]);
        if (!Array.isArray(studentsResult?.students) || !Array.isArray(booksResult?.books)) {
            throw new Error("The library service returned unexpected student or book data.");
        }

        const students = studentsResult.students;
        const books = booksResult.books.filter(
            (book) => Number.isInteger(book.available_copies) && book.available_copies > 0
        );

        setSelectOptions(
            studentSelect,
            students.length ? "Select a student" : "No students found",
            students.map((student) => ({
                value: student.id,
                label: `${student.name} (${student.usn})`
            }))
        );
        setSelectOptions(
            bookSelect,
            books.length ? "Select an available book" : "No books available",
            books.map((book) => ({
                value: book.id,
                label: `${book.title} — ${book.author} (${book.available_copies} available)`
            }))
        );

        studentSelect.disabled = students.length === 0;
        bookSelect.disabled = books.length === 0;
        createIssueButton.disabled = students.length === 0 || books.length === 0;
        if (!students.length) {
            setIssueFormMessage("Add a student before issuing a book.", "error");
        } else if (!books.length) {
            setIssueFormMessage("There are no books with available copies to issue.", "error");
        } else {
            setIssueFormMessage("", "");
        }
    } catch (error) {
        setIssueFormMessage(error.message || "Couldn't load students and books.", "error");
    }
}

function addTextCell(row, value) {
    const cell = document.createElement("td");
    cell.textContent = value === null || value === undefined || value === "" ? "—" : String(value);
    row.append(cell);
    return cell;
}

function addEntityCell(row, title, detail) {
    const cell = document.createElement("td");
    cell.className = "issue-entity-cell";
    const titleElement = document.createElement("strong");
    titleElement.textContent = title;
    const detailElement = document.createElement("span");
    detailElement.textContent = detail;
    cell.append(titleElement, detailElement);
    row.append(cell);
}

function renderIssues(issues) {
    if (issues.length === 0) {
        const row = document.createElement("tr");
        const cell = document.createElement("td");
        cell.className = "issue-table-placeholder";
        cell.colSpan = 7;
        cell.textContent = "No issue records found.";
        row.append(cell);
        issuesList.replaceChildren(row);
        return;
    }

    const rows = issues.map((issue) => {
        const row = document.createElement("tr");
        addTextCell(row, issue.id);
        addEntityCell(row, issue.student_name, issue.usn);
        addEntityCell(row, issue.book_title, issue.isbn);
        addTextCell(row, issue.issue_date);
        addTextCell(row, issue.due_date);
        addTextCell(row, issue.return_date);

        const statusCell = document.createElement("td");
        const status = document.createElement("span");
        status.className = `issue-status${issue.status === "returned" ? " is-returned" : ""}`;
        status.textContent = issue.status;
        statusCell.append(status);
        row.append(statusCell);
        return row;
    });

    issuesList.replaceChildren(...rows);
}

async function loadIssues(search = searchInput.value.trim()) {
    issuesList.innerHTML = '<tr><td class="issue-table-placeholder" colspan="7">Loading issue records...</td></tr>';
    const query = search ? `?search=${encodeURIComponent(search)}` : "";

    try {
        const result = await requestApi(`${ISSUES_API_URL}${query}`);
        if (!Array.isArray(result?.issues)) {
            throw new Error("The issue service returned an unexpected response.");
        }
        renderIssues(result.issues);
    } catch (error) {
        const row = document.createElement("tr");
        const cell = document.createElement("td");
        cell.className = "issue-table-placeholder";
        cell.colSpan = 7;
        cell.textContent = "Issue records couldn't be loaded.";
        row.append(cell);
        issuesList.replaceChildren(row);
        setIssuesMessage(error.message || "Couldn't load issue records. Please try again.", "error");
    }
}

issueForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    setIssueFormMessage("", "");
    if (!issueForm.reportValidity()) {
        return;
    }

    const payload = {
        student_id: Number(studentSelect.value),
        book_id: Number(bookSelect.value)
    };
    createIssueButton.disabled = true;
    createIssueButton.textContent = "Issuing book...";

    try {
        const result = await requestApi(ISSUES_API_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload)
        });
        issueForm.reset();
        setIssuesMessage("", "");
        await Promise.all([loadIssueOptions(), loadIssues()]);
        setIssueFormMessage(
            `Book issued successfully. Due date: ${result.issue.due_date}.`,
            "success"
        );
    } catch (error) {
        setIssueFormMessage(error.message || "Couldn't issue the book. Please try again.", "error");
    } finally {
        createIssueButton.textContent = "Issue book";
        createIssueButton.disabled = studentSelect.disabled || bookSelect.disabled;
    }
});

searchForm.addEventListener("submit", (event) => {
    event.preventDefault();
    setIssuesMessage("", "");
    loadIssues();
});

clearSearchButton.addEventListener("click", () => {
    searchInput.value = "";
    setIssuesMessage("", "");
    loadIssues("");
});

loadIssueOptions();
loadIssues();
