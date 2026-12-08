const loginForm = document.querySelector("#login-form");
const passwordInput = document.querySelector("#password");
const passwordToggle = document.querySelector("#password-toggle");
const passwordToggleLabel = document.querySelector("#password-toggle-label");
const formMessage = document.querySelector("#form-message");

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

loginForm.addEventListener("submit", (event) => {
    event.preventDefault();
    formMessage.textContent = "";

    if (!loginForm.checkValidity()) {
        loginForm.reportValidity();
        return;
    }

    formMessage.textContent =
        "Authentication is not connected yet. Your details have not been sent.";
});