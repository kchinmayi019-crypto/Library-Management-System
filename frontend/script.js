const AUTH_LOGIN_URL = window.apiUrl("/auth/login");
const STUDENT_LOGIN_URL = window.apiUrl("/auth/student-login");
const loginForm = document.querySelector("#login-form");
const emailInput = document.querySelector("#email");
const passwordInput = document.querySelector("#password");
const passwordToggle = document.querySelector("#password-toggle");
const passwordToggleLabel = document.querySelector("#password-toggle-label");
const formMessage = document.querySelector("#form-message");
const loginButton = loginForm.querySelector('button[type="submit"]');
const studentLoginOption = document.querySelector("#student-login-option");
const adminLoginOption = document.querySelector("#admin-login-option");
const adminLoginPanel = document.querySelector("#admin-login-panel");
const studentLoginPanel = document.querySelector("#student-login-panel");
const studentLoginForm = document.querySelector("#student-login-form");
const studentUsnInput = document.querySelector("#student-usn");
const studentPasswordInput = document.querySelector("#student-password");
const studentFormMessage = document.querySelector("#student-form-message");
const studentLoginButton = studentLoginForm.querySelector('button[type="submit"]');
let activeLoginType = "admin";

function selectLoginType(type) {
    const isStudent = type === "student";
    if (activeLoginType !== type) {
        passwordInput.value = "";
        studentPasswordInput.value = "";
        formMessage.textContent = "";
        studentFormMessage.textContent = "";
    }
    activeLoginType = type;
    studentLoginPanel.hidden = !isStudent;
    adminLoginPanel.hidden = isStudent;
    studentLoginOption.classList.toggle("is-active", isStudent);
    adminLoginOption.classList.toggle("is-active", !isStudent);
    studentLoginOption.setAttribute("aria-pressed", String(isStudent));
    adminLoginOption.setAttribute("aria-pressed", String(!isStudent));
}

adminLoginOption.addEventListener("click", () => selectLoginType("admin"));
studentLoginOption.addEventListener("click", () => selectLoginType("student"));

passwordToggle.addEventListener("click", () => {
    const shouldShowPassword = passwordInput.type === "password";

    passwordInput.type = shouldShowPassword ? "text" : "password";
    passwordToggle.setAttribute("aria-pressed", String(shouldShowPassword));
    passwordToggle.setAttribute(
        "aria-label",
        shouldShowPassword ? "Hide password" : "Show password"
    );
    passwordToggleLabel.textContent = shouldShowPassword ? "Hide" : "Show";
});

loginForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    formMessage.textContent = "";
    formMessage.classList.remove("is-success");

    if (!loginForm.checkValidity()) {
        loginForm.reportValidity();
        return;
    }

    const email = emailInput.value.trim();
    const password = passwordInput.value;
    if (!email || !password) {
        formMessage.textContent = "Enter your email address and password to sign in.";
        return;
    }

    loginButton.disabled = true;
    loginForm.setAttribute("aria-busy", "true");
    formMessage.textContent = "Signing in...";

    try {
        const response = await fetch(AUTH_LOGIN_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email, password })
        });

        if (response.status === 401) {
            formMessage.textContent = "That email or password doesn't match our records. Please try again.";
            return;
        }

        if (response.status === 400) {
            formMessage.textContent = "Please check your email and password, then try again.";
            return;
        }

        if (!response.ok) {
            formMessage.textContent = "Sign-in is temporarily unavailable. Please try again later.";
            return;
        }

        const result = await response.json();
        const admin = result?.admin;
        if (
            !admin ||
            typeof result.token !== "string" ||
            !result.token.trim() ||
            typeof admin.id !== "number" ||
            typeof admin.name !== "string" ||
            !admin.name.trim() ||
            typeof admin.email !== "string"
        ) {
            formMessage.textContent = "We couldn't complete your sign-in. Please try again.";
            return;
        }

        sessionStorage.setItem("adminToken", result.token);
        sessionStorage.removeItem("studentToken");
        sessionStorage.setItem(
            "admin",
            JSON.stringify({
                id: admin.id,
                name: admin.name,
                email: admin.email
            })
        );
        passwordInput.value = "";
        window.location.href = "dashboard.html";
    } catch {
        formMessage.textContent = "We couldn't complete your sign-in. Please try again.";
    } finally {
        loginButton.disabled = false;
        loginForm.removeAttribute("aria-busy");
    }
});

studentLoginForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    studentFormMessage.textContent = "";
    studentFormMessage.classList.remove("is-success");

    if (!studentLoginForm.checkValidity()) {
        studentLoginForm.reportValidity();
        return;
    }

    const usn = studentUsnInput.value.trim();
    const password = studentPasswordInput.value;
    if (!usn || !password) {
        studentFormMessage.textContent = "Enter your USN and password to sign in.";
        return;
    }

    studentLoginButton.disabled = true;
    studentLoginForm.setAttribute("aria-busy", "true");
    studentFormMessage.textContent = "Signing in...";

    try {
        const response = await fetch(STUDENT_LOGIN_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ usn, password })
        });

        if (response.status === 401) {
            studentFormMessage.textContent = "That USN or password doesn't match our records. Please try again.";
            return;
        }

        if (response.status === 400) {
            studentFormMessage.textContent = "Please check your USN and password, then try again.";
            return;
        }

        if (response.status === 429) {
            studentFormMessage.textContent = "Too many sign-in attempts. Please wait a while and try again.";
            return;
        }

        if (!response.ok) {
            studentFormMessage.textContent = "Sign-in is temporarily unavailable. Please try again later.";
            return;
        }

        const result = await response.json();
        if (
            !result ||
            typeof result.token !== "string" ||
            !result.token.trim() ||
            !result.student ||
            typeof result.student.id !== "number" ||
            typeof result.student.usn !== "string" ||
            typeof result.student.name !== "string"
        ) {
            studentFormMessage.textContent = "We couldn't complete your sign-in. Please try again.";
            return;
        }

        sessionStorage.removeItem("adminToken");
        sessionStorage.removeItem("admin");
        sessionStorage.setItem("studentToken", result.token);
        studentPasswordInput.value = "";
        window.location.href = "student-dashboard.html";
    } catch {
        studentFormMessage.textContent = "We couldn't complete your sign-in. Please try again.";
    } finally {
        studentLoginButton.disabled = false;
        studentLoginForm.removeAttribute("aria-busy");
    }
});
