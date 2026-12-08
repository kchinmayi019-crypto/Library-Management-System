const BOOKS_API_URL = "http://localhost:5000/api/books";
const booksList = document.querySelector("#books-list");
const booksMessage = document.querySelector("#books-message");
const searchForm = document.querySelector("#search-form");
const searchInput = document.querySelector("#book-search");
const clearSearchButton = document.querySelector("#clear-search");
const addBookButton = document.querySelector("#add-book-button");
const bookDialog = document.querySelector("#book-dialog");
const bookForm = document.querySelector("#book-form");
const dialogTitle = document.querySelector("#dialog-title");
const bookFormMessage = document.querySelector("#book-form-message");
const saveBookButton = document.querySelector("#save-book");
const totalCopiesInput = document.querySelector("#total-copies");
const availableCopiesInput = document.querySelector("#available-copies");

let books = [];
let editingBookId = null;
let availableCopiesTouched = false;

async function requestBooks(url, options) {
    const token = sessionStorage.getItem("adminToken");
    if (!token) {
        sessionStorage.clear();
        window.location.replace("index.html");
        throw new Error("Please sign in to manage books.");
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
        throw new Error("Couldn't connect to the books service. Please try again.");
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

function setBooksMessage(message, type) {
    booksMessage.textContent = message;
    booksMessage.classList.toggle("is-success", type === "success");
}

function addTextCell(row, value) {
    const cell = document.createElement("td");
    cell.textContent = value === null || value === undefined || value === "" ? "—" : String(value);
    row.append(cell);
    return cell;
}

function createActionButton(label, action, id, title, extraClass) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `table-action${extraClass ? ` ${extraClass}` : ""}`;
    button.textContent = label;
    button.setAttribute("aria-label", `${label} ${title}`);
    button.dataset.action = action;
    button.dataset.bookId = String(id);
    return button;
}

function renderBooks() {
    if (books.length === 0) {
        const row = document.createElement("tr");
        const cell = document.createElement("td");
        cell.className = "table-placeholder";
        cell.colSpan = 8;
        cell.textContent = "No books found.";
        row.append(cell);
        booksList.replaceChildren(row);
        return;
    }

    const rows = books.map((book) => {
        const row = document.createElement("tr");
        addTextCell(row, book.id);
        addTextCell(row, book.isbn);

        const titleCell = document.createElement("td");
        titleCell.className = "book-title-cell";
        const title = document.createElement("strong");
        title.textContent = book.title;
        const author = document.createElement("span");
        author.textContent = book.author;
        titleCell.append(title, author);
        row.append(titleCell);

        addTextCell(row, book.category);
        addTextCell(row, book.publisher);

        const copiesCell = document.createElement("td");
        copiesCell.className = "copies-value";
        copiesCell.textContent = `${book.available_copies} / ${book.total_copies}`;
        row.append(copiesCell);
        addTextCell(row, String(book.date_added || "").slice(0, 10));

        const actionsCell = document.createElement("td");
        const actions = document.createElement("div");
        actions.className = "row-actions";
        actions.append(
            createActionButton("Edit", "edit", book.id, book.title, ""),
            createActionButton("Delete", "delete", book.id, book.title, "is-delete")
        );
        actionsCell.append(actions);
        row.append(actionsCell);
        return row;
    });

    booksList.replaceChildren(...rows);
}

async function loadBooks(search = searchInput.value.trim()) {
    booksList.innerHTML = '<tr><td class="table-placeholder" colspan="8">Loading books...</td></tr>';
    const query = search ? `?search=${encodeURIComponent(search)}` : "";

    try {
        const result = await requestBooks(`${BOOKS_API_URL}${query}`);
        if (!result || !Array.isArray(result.books)) {
            throw new Error("The books service returned an unexpected response.");
        }
        books = result.books;
        renderBooks();
    } catch (error) {
        const row = document.createElement("tr");
        const cell = document.createElement("td");
        cell.className = "table-placeholder";
        cell.colSpan = 8;
        cell.textContent = "The catalog couldn't be loaded.";
        row.append(cell);
        booksList.replaceChildren(row);
        setBooksMessage(error.message || "Couldn't load books. Please try again.", "error");
    }
}

function openBookDialog(book) {
    bookForm.reset();
    bookFormMessage.textContent = "";
    availableCopiesTouched = false;
    editingBookId = book ? book.id : null;

    if (book) {
        dialogTitle.textContent = "Edit book";
        document.querySelector("#book-id").value = book.id;
        document.querySelector("#isbn").value = book.isbn;
        document.querySelector("#title").value = book.title;
        document.querySelector("#author").value = book.author;
        document.querySelector("#category").value = book.category;
        document.querySelector("#publisher").value = book.publisher || "";
        totalCopiesInput.value = book.total_copies;
        availableCopiesInput.value = book.available_copies;
    } else {
        dialogTitle.textContent = "Add a book";
        bookForm.querySelector("#book-id").value = "";
        totalCopiesInput.value = "1";
        availableCopiesInput.value = "1";
    }

    bookDialog.showModal();
}

addBookButton.addEventListener("click", () => openBookDialog(null));
document.querySelector("#close-dialog").addEventListener("click", () => bookDialog.close());
document.querySelector("#cancel-book").addEventListener("click", () => bookDialog.close());

bookDialog.addEventListener("close", () => {
    bookForm.reset();
    editingBookId = null;
    availableCopiesTouched = false;
    bookFormMessage.textContent = "";
});

totalCopiesInput.addEventListener("input", () => {
    if (!editingBookId && !availableCopiesTouched) {
        availableCopiesInput.value = totalCopiesInput.value;
    }
    availableCopiesInput.setCustomValidity("");
});

availableCopiesInput.addEventListener("input", () => {
    availableCopiesTouched = true;
    availableCopiesInput.setCustomValidity("");
});

bookForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    bookFormMessage.textContent = "";
    availableCopiesInput.setCustomValidity("");

    if (!bookForm.reportValidity()) {
        return;
    }

    const totalCopies = Number(totalCopiesInput.value);
    const availableCopies = Number(availableCopiesInput.value);
    if (availableCopies > totalCopies) {
        availableCopiesInput.setCustomValidity("Available copies cannot exceed total copies.");
        availableCopiesInput.reportValidity();
        return;
    }
    availableCopiesInput.setCustomValidity("");

    const formData = new FormData(bookForm);
    const payload = {
        isbn: formData.get("isbn").trim(),
        title: formData.get("title").trim(),
        author: formData.get("author").trim(),
        category: formData.get("category").trim(),
        publisher: formData.get("publisher").trim(),
        total_copies: totalCopies,
        available_copies: availableCopies
    };
    const isEditing = editingBookId !== null;
    const url = isEditing ? `${BOOKS_API_URL}/${editingBookId}` : BOOKS_API_URL;
    const method = isEditing ? "PUT" : "POST";
    saveBookButton.disabled = true;
    saveBookButton.textContent = isEditing ? "Saving changes..." : "Adding book...";

    try {
        await requestBooks(url, {
            method,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload)
        });
        bookDialog.close();
        setBooksMessage(isEditing ? "Book updated successfully." : "Book added successfully.", "success");
        await loadBooks();
    } catch (error) {
        bookFormMessage.textContent = error.message || "Couldn't save the book. Please try again.";
    } finally {
        saveBookButton.disabled = false;
        saveBookButton.textContent = "Save book";
    }
});

searchForm.addEventListener("submit", (event) => {
    event.preventDefault();
    setBooksMessage("", "");
    loadBooks();
});

clearSearchButton.addEventListener("click", () => {
    searchInput.value = "";
    setBooksMessage("", "");
    loadBooks("");
});

booksList.addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-action]");
    if (!button) {
        return;
    }

    const id = Number(button.dataset.bookId);
    const book = books.find((item) => item.id === id);
    if (!book) {
        return;
    }

    if (button.dataset.action === "edit") {
        openBookDialog(book);
        return;
    }

    if (button.dataset.action !== "delete" || !window.confirm(`Delete "${book.title}" from the catalog?`)) {
        return;
    }

    button.disabled = true;
    try {
        await requestBooks(`${BOOKS_API_URL}/${id}`, { method: "DELETE" });
        setBooksMessage("Book deleted successfully.", "success");
        await loadBooks();
    } catch (error) {
        setBooksMessage(error.message || "Couldn't delete the book. Please try again.", "error");
        button.disabled = false;
    }
});

loadBooks();
