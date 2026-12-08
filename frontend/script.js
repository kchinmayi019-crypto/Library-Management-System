const AUTH_LOGIN_URL = "http://localhost:5000/api/auth/login";
const loginForm = document.querySelector("#login-form");
const emailInput = document.querySelector("#email");
const passwordInput = document.querySelector("#password");
const passwordToggle = document.querySelector("#password-toggle");
const passwordToggleLabel = document.querySelector("#password-toggle-label");
const formMessage = document.querySelector("#form-message");
const loginButton = loginForm.querySelector('button[type="submit"]');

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
