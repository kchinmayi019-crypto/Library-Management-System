const STUDENTS_API_URL = window.apiUrl("/students");
const studentsList = document.querySelector("#students-list");
const studentsMessage = document.querySelector("#students-message");
const searchForm = document.querySelector("#search-form");
const searchInput = document.querySelector("#student-search");
const clearSearchButton = document.querySelector("#clear-search");
const addStudentButton = document.querySelector("#add-student-button");
const studentDialog = document.querySelector("#student-dialog");
const studentForm = document.querySelector("#student-form");
const dialogTitle = document.querySelector("#dialog-title");
const studentFormMessage = document.querySelector("#student-form-message");
const saveStudentButton = document.querySelector("#save-student");

let students = [];
let editingStudentId = null;

async function requestStudents(url, options, responsePolicy = {}) {
    const token = sessionStorage.getItem("adminToken");
    if (!token) {
        sessionStorage.clear();
        window.location.replace("index.html");
        throw new Error("Please sign in to manage students.");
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
        throw new Error("Couldn't connect to the students service. Please try again.");
    }

    if (response.status === 401) {
        sessionStorage.clear();
        window.location.replace("index.html");
        throw new Error("Your session has expired. Please sign in again.");
    }

    if (!response.ok) {
        if (responsePolicy.showApiError !== false) {
            let result = null;
            try {
                result = await response.json();
            } catch {
                result = null;
            }
            throw new Error(result?.message || "The request couldn't be completed. Please try again.");
        }

        throw new Error(
            response.status === 400
                ? "The password must contain at least 12 characters and no more than 72 UTF-8 bytes."
                : response.status === 404
                  ? "That student record could not be found."
                  : "The login password couldn't be updated. Please try again."
        );
    }

    if (responsePolicy.skipSuccessBody) {
        return null;
    }

    try {
        return await response.json();
    } catch {
        return null;
    }
}

function setStudentsMessage(message, type) {
    studentsMessage.textContent = message;
    studentsMessage.classList.toggle("is-success", type === "success");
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

function createActionButton(label, action, student) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `student-action${action === "delete" ? " is-delete" : ""}`;
    button.textContent = label;
    button.setAttribute("aria-label", `${label} ${student.name}`);
    button.dataset.action = action;
    button.dataset.studentId = String(student.id);
    return button;
}

function renderStudents() {
    if (students.length === 0) {
        const row = document.createElement("tr");
        const cell = document.createElement("td");
        cell.className = "student-table-placeholder";
        cell.colSpan = 8;
        cell.textContent = "No students found.";
        row.append(cell);
        studentsList.replaceChildren(row);
        return;
    }

    const rows = students.map((student) => {
        const row = document.createElement("tr");
        addTextCell(row, student.id);
        addTextCell(row, student.usn, "student-usn");
        addTextCell(row, student.name, "student-name-cell");
        addTextCell(row, student.email);
        addTextCell(row, student.phone);
        addTextCell(row, student.department);
        addTextCell(row, String(student.created_at || "").slice(0, 10));

        const actionsCell = document.createElement("td");
        const actions = document.createElement("div");
        actions.className = "student-row-actions";
        actions.append(
            createActionButton("Edit", "edit", student),
            createActionButton("Set login password", "account", student),
            createActionButton("Delete", "delete", student)
        );
        actionsCell.append(actions);
        row.append(actionsCell);
        return row;
    });

    studentsList.replaceChildren(...rows);
}

function openStudentAccountDialog(student) {
    const accountDialog = document.querySelector("#student-account-dialog");
    const accountForm = document.querySelector("#student-account-form");
    accountForm.reset();
    document.querySelector("#student-account-message").textContent = "";
    document.querySelector("#student-account-copy").textContent =
        `Set or reset the login password for ${student.name} (${student.usn}).`;
    accountDialog.dataset.studentId = String(student.id);
    accountDialog.showModal();
    document.querySelector("#student-account-password").focus();
}

async function loadStudents(search = searchInput.value.trim()) {
    studentsList.innerHTML = '<tr><td class="student-table-placeholder" colspan="8">Loading students...</td></tr>';
    const query = search ? `?search=${encodeURIComponent(search)}` : "";

    try {
        const result = await requestStudents(`${STUDENTS_API_URL}${query}`);
        if (!result || !Array.isArray(result.students)) {
            throw new Error("The students service returned an unexpected response.");
        }
        students = result.students;
        renderStudents();
    } catch (error) {
        const row = document.createElement("tr");
        const cell = document.createElement("td");
        cell.className = "student-table-placeholder";
        cell.colSpan = 8;
        cell.textContent = "The student list couldn't be loaded.";
        row.append(cell);
        studentsList.replaceChildren(row);
        setStudentsMessage(error.message || "Couldn't load students. Please try again.", "error");
    }
}

function openStudentDialog(student) {
    studentForm.reset();
    studentFormMessage.textContent = "";
    editingStudentId = student ? student.id : null;

    if (student) {
        dialogTitle.textContent = "Edit student";
        document.querySelector("#student-id").value = student.id;
        document.querySelector("#usn").value = student.usn;
        document.querySelector("#student-name").value = student.name;
        document.querySelector("#email").value = student.email;
        document.querySelector("#phone").value = student.phone;
        document.querySelector("#department").value = student.department;
    } else {
        dialogTitle.textContent = "Add a student";
        document.querySelector("#student-id").value = "";
    }

    studentDialog.showModal();
}

addStudentButton.addEventListener("click", () => openStudentDialog(null));
document.querySelector("#close-dialog").addEventListener("click", () => studentDialog.close());
document.querySelector("#cancel-student").addEventListener("click", () => studentDialog.close());

const studentAccountDialog = document.querySelector("#student-account-dialog");
const studentAccountForm = document.querySelector("#student-account-form");
const studentAccountPassword = document.querySelector("#student-account-password");
const studentAccountMessage = document.querySelector("#student-account-message");
const saveStudentAccountButton = document.querySelector("#save-student-account");

document.querySelector("#close-account-dialog").addEventListener("click", () => {
    studentAccountDialog.close();
});
document.querySelector("#cancel-account").addEventListener("click", () => {
    studentAccountDialog.close();
});

studentAccountDialog.addEventListener("close", () => {
    studentAccountForm.reset();
    studentAccountDialog.dataset.studentId = "";
    studentAccountMessage.textContent = "";
});

studentDialog.addEventListener("close", () => {
    studentForm.reset();
    editingStudentId = null;
    studentFormMessage.textContent = "";
});

studentAccountForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    studentAccountMessage.textContent = "";

    if (!studentAccountForm.reportValidity()) {
        return;
    }

    const studentId = studentAccountDialog.dataset.studentId;
    const password = studentAccountPassword.value;
    if (!/^[1-9]\d*$/.test(studentId)) {
        studentAccountMessage.textContent = "Select a student before setting a password.";
        return;
    }

    saveStudentAccountButton.disabled = true;
    saveStudentAccountButton.textContent = "Saving password...";
    try {
        await requestStudents(
            `${STUDENTS_API_URL}/${studentId}/account`,
            {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ password })
            },
            { skipSuccessBody: true, showApiError: false }
        );
        studentAccountDialog.close();
        setStudentsMessage(
            "Student login password updated. Share the temporary password using a secure channel.",
            "success"
        );
    } catch (error) {
        studentAccountMessage.textContent =
            error.message || "Couldn't update the login password. Please try again.";
    } finally {
        saveStudentAccountButton.disabled = false;
        saveStudentAccountButton.textContent = "Set password";
    }
});

studentForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    studentFormMessage.textContent = "";

    if (!studentForm.reportValidity()) {
        return;
    }

    const formData = new FormData(studentForm);
    const payload = {
        usn: formData.get("usn").trim(),
        name: formData.get("name").trim(),
        email: formData.get("email").trim(),
        phone: formData.get("phone").trim(),
        department: formData.get("department").trim()
    };
    const isEditing = editingStudentId !== null;
    const url = isEditing ? `${STUDENTS_API_URL}/${editingStudentId}` : STUDENTS_API_URL;
    saveStudentButton.disabled = true;
    saveStudentButton.textContent = isEditing ? "Saving changes..." : "Adding student...";

    try {
        await requestStudents(url, {
            method: isEditing ? "PUT" : "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload)
        });
        studentDialog.close();
        setStudentsMessage(
            isEditing ? "Student updated successfully." : "Student added successfully.",
            "success"
        );
        await loadStudents();
    } catch (error) {
        studentFormMessage.textContent = error.message || "Couldn't save the student. Please try again.";
    } finally {
        saveStudentButton.disabled = false;
        saveStudentButton.textContent = "Save student";
    }
});

searchForm.addEventListener("submit", (event) => {
    event.preventDefault();
    setStudentsMessage("", "");
    loadStudents();
});

clearSearchButton.addEventListener("click", () => {
    searchInput.value = "";
    setStudentsMessage("", "");
    loadStudents("");
});

studentsList.addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-action]");
    if (!button) {
        return;
    }

    const id = Number(button.dataset.studentId);
    const student = students.find((item) => item.id === id);
    if (!student) {
        return;
    }

    if (button.dataset.action === "edit") {
        openStudentDialog(student);
        return;
    }

    if (button.dataset.action === "account") {
        openStudentAccountDialog(student);
        return;
    }

    if (
        button.dataset.action !== "delete" ||
        !window.confirm(`Delete "${student.name}" from the student directory?`)
    ) {
        return;
    }

    button.disabled = true;
    try {
        await requestStudents(`${STUDENTS_API_URL}/${id}`, { method: "DELETE" });
        setStudentsMessage("Student deleted successfully.", "success");
        await loadStudents();
    } catch (error) {
        setStudentsMessage(error.message || "Couldn't delete the student. Please try again.", "error");
        button.disabled = false;
    }
});

loadStudents();
