const REPORTS_API_URL = "http://localhost:5000/api/analytics/reports";
const reportFilterForm = document.querySelector("#report-filter-form");
const startDateInput = document.querySelector("#report-start-date");
const endDateInput = document.querySelector("#report-end-date");
const reportsStatus = document.querySelector("#reports-status");
const mostBorrowedChart = document.querySelector("#most-borrowed-chart");
const monthlyBorrowingChart = document.querySelector("#monthly-borrowing-chart");
const recentIssuesList = document.querySelector("#recent-issues-list");
const recentReturnsList = document.querySelector("#recent-returns-list");
const pendingStudentsList = document.querySelector("#pending-students-list");
const currencyFormatter = new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 0,
    maximumFractionDigits: 2
});

function getDefaultDateRange() {
    const end = new Date();
    const start = new Date(end);
    start.setUTCDate(1);
    start.setUTCMonth(start.getUTCMonth() - 11);
    return {
        start: start.toISOString().slice(0, 10),
        end: end.toISOString().slice(0, 10)
    };
}

async function requestApi(url) {
    const token = sessionStorage.getItem("adminToken");
    if (!token) {
        sessionStorage.clear();
        window.location.replace("index.html");
        throw new Error("Please sign in to view reports.");
    }

    let response;
    try {
        response = await fetch(url, {
            headers: { Authorization: `Bearer ${token}` }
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
        throw new Error(result?.message || "Reports couldn't be loaded. Please try again.");
    }
    return result;
}

function setReportStatus(message, type) {
    reportsStatus.textContent = message;
    reportsStatus.classList.toggle("is-error", type === "error");
}

function appendSvgElement(svg, name, attributes, text) {
    const element = document.createElementNS("http://www.w3.org/2000/svg", name);
    for (const [attribute, value] of Object.entries(attributes)) {
        element.setAttribute(attribute, String(value));
    }
    if (text !== undefined) {
        element.textContent = String(text);
    }
    svg.append(element);
    return element;
}

function setChartMessage(container, message) {
    const paragraph = document.createElement("p");
    paragraph.className = "report-chart-empty";
    paragraph.textContent = message;
    container.replaceChildren(paragraph);
}

function renderMostBorrowedChart(books) {
    if (books.length === 0) {
        setChartMessage(mostBorrowedChart, "No book issues in this date range.");
        return;
    }

    const width = 720;
    const left = 210;
    const right = 54;
    const rowHeight = 38;
    const top = 18;
    const height = top + books.length * rowHeight + 8;
    const maximum = Math.max(...books.map((book) => book.borrow_count), 1);
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.setAttribute("width", String(width));
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", "Most borrowed books by issue count");
    appendSvgElement(svg, "title", {}, "Most borrowed books");

    books.forEach((book, index) => {
        const y = top + index * rowHeight;
        const label = String(book.title || "Untitled book");
        const displayLabel = label.length > 27 ? `${label.slice(0, 24)}...` : label;
        const labelElement = appendSvgElement(
            svg,
            "text",
            { x: left - 12, y: y + 15, "text-anchor": "end" },
            displayLabel
        );
        appendSvgElement(labelElement, "title", {}, label);

        const barWidth = Math.max(2, (book.borrow_count / maximum) * (width - left - right));
        appendSvgElement(svg, "rect", {
            x: left,
            y: y + 3,
            width: barWidth,
            height: 18,
            rx: 5,
            class: "chart-bar"
        });
        appendSvgElement(
            svg,
            "text",
            { x: left + barWidth + 8, y: y + 16, class: "chart-value" },
            book.borrow_count
        );
    });

    mostBorrowedChart.replaceChildren(svg);
}

function renderMonthlyChart(months) {
    if (months.length === 0) {
        setChartMessage(monthlyBorrowingChart, "No borrowing activity in this date range.");
        return;
    }

    const width = Math.max(620, months.length * 66 + 72);
    const height = 235;
    const left = 42;
    const right = 18;
    const top = 20;
    const bottom = 52;
    const chartHeight = height - top - bottom;
    const maximum = Math.max(...months.map((month) => month.borrow_count), 1);
    const step = (width - left - right) / months.length;
    const barWidth = Math.min(34, step * 0.62);
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.setAttribute("width", String(width));
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", "Monthly number of books issued");
    appendSvgElement(svg, "title", {}, "Monthly borrowing activity");

    [0, 0.5, 1].forEach((ratio) => {
        const y = top + chartHeight * ratio;
        appendSvgElement(svg, "line", {
            x1: left,
            y1: y,
            x2: width - right,
            y2: y,
            class: "chart-gridline"
        });
        appendSvgElement(
            svg,
            "text",
            { x: left - 8, y: y + 4, "text-anchor": "end" },
            Math.round(maximum * (1 - ratio))
        );
    });

    months.forEach((month, index) => {
        const x = left + step * index + (step - barWidth) / 2;
        const barHeight = (month.borrow_count / maximum) * chartHeight;
        const y = top + chartHeight - barHeight;
        appendSvgElement(svg, "rect", {
            x,
            y,
            width: barWidth,
            height: Math.max(2, barHeight),
            rx: 4,
            class: index % 2 === 0 ? "chart-bar" : "chart-bar-secondary"
        });
        appendSvgElement(
            svg,
            "text",
            { x: x + barWidth / 2, y: height - 23, "text-anchor": "middle" },
            month.month
        );
        appendSvgElement(
            svg,
            "text",
            { x: x + barWidth / 2, y: Math.max(top + 10, y - 5), "text-anchor": "middle", class: "chart-value" },
            month.borrow_count
        );
    });

    monthlyBorrowingChart.replaceChildren(svg);
}

function renderTable(tbody, rows, columns, emptyMessage) {
    if (rows.length === 0) {
        const row = document.createElement("tr");
        const cell = document.createElement("td");
        cell.className = "report-placeholder";
        cell.colSpan = columns.length;
        cell.textContent = emptyMessage;
        row.append(cell);
        tbody.replaceChildren(row);
        return;
    }

    const tableRows = rows.map((item) => {
        const row = document.createElement("tr");
        for (const column of columns) {
            const cell = document.createElement("td");
            const value = column.format ? column.format(item[column.key], item) : item[column.key];
            cell.textContent = value === null || value === undefined || value === ""
                ? "—"
                : String(value);
            row.append(cell);
        }
        return row;
    });
    tbody.replaceChildren(...tableRows);
}

function renderReports(result) {
    renderMostBorrowedChart(result.most_borrowed_books);
    renderMonthlyChart(result.monthly_borrowing);
    renderTable(
        recentIssuesList,
        result.recent_issues,
        [
            { key: "student_name" },
            { key: "usn" },
            { key: "book_title" },
            { key: "issue_date" },
            { key: "due_date" },
            { key: "status", format: (status) => status === "issued" ? "Issued" : "Returned" }
        ],
        "No issues found in this date range."
    );
    renderTable(
        recentReturnsList,
        result.recent_returns,
        [
            { key: "student_name" },
            { key: "usn" },
            { key: "book_title" },
            { key: "return_date" }
        ],
        "No returns found in this date range."
    );
    renderTable(
        pendingStudentsList,
        result.students_with_pending_fines,
        [
            { key: "name" },
            { key: "usn" },
            { key: "pending_fine_count" },
            { key: "pending_amount", format: (amount) => currencyFormatter.format(amount) }
        ],
        "No students have pending fines."
    );
}

async function loadReports() {
    if (!reportFilterForm.reportValidity()) {
        return;
    }
    const startDate = startDateInput.value;
    const endDate = endDateInput.value;
    if (startDate > endDate) {
        setReportStatus("The start date must be on or before the end date.", "error");
        return;
    }

    setReportStatus("Loading reports...", "");
    setChartMessage(mostBorrowedChart, "Loading chart...");
    setChartMessage(monthlyBorrowingChart, "Loading chart...");
    renderTable(recentIssuesList, [], [{}, {}, {}, {}, {}, {}], "Loading issues...");
    renderTable(recentReturnsList, [], [{}, {}, {}, {}], "Loading returns...");
    renderTable(pendingStudentsList, [], [{}, {}, {}, {}], "Loading pending fines...");

    const parameters = new URLSearchParams({
        start_date: startDate,
        end_date: endDate
    });
    try {
        const result = await requestApi(`${REPORTS_API_URL}?${parameters.toString()}`);
        const arrayFields = [
            "most_borrowed_books",
            "recent_issues",
            "recent_returns",
            "students_with_pending_fines",
            "monthly_borrowing"
        ];
        if (!result || arrayFields.some((field) => !Array.isArray(result[field]))) {
            throw new Error("The analytics service returned an unexpected response.");
        }
        renderReports(result);
        setReportStatus(
            `Showing ${result.date_range.start_date} through ${result.date_range.end_date} (inclusive).`,
            ""
        );
    } catch (error) {
        setChartMessage(mostBorrowedChart, "This chart couldn't be loaded.");
        setChartMessage(monthlyBorrowingChart, "This chart couldn't be loaded.");
        renderTable(recentIssuesList, [], [{}, {}, {}, {}, {}, {}], "Issues couldn't be loaded.");
        renderTable(recentReturnsList, [], [{}, {}, {}, {}], "Returns couldn't be loaded.");
        renderTable(pendingStudentsList, [], [{}, {}, {}, {}], "Pending fines couldn't be loaded.");
        setReportStatus(
            error.message || "Reports couldn't be loaded. Please try again.",
            "error"
        );
    }
}

reportFilterForm.addEventListener("submit", (event) => {
    event.preventDefault();
    loadReports();
});

const defaultRange = getDefaultDateRange();
startDateInput.value = defaultRange.start;
endDateInput.value = defaultRange.end;
loadReports();
