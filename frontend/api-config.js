(function configureLibraryApi() {
    const config = window.LMS_RUNTIME_CONFIG;
    if (!config || typeof config.apiBaseUrl !== "string") {
        throw new Error(
            "Frontend API configuration is missing. Run `npm run configure:frontend` from the backend directory."
        );
    }

    let apiBaseUrl;
    try {
        apiBaseUrl = new URL(config.apiBaseUrl);
    } catch {
        throw new Error("Frontend API configuration must contain a valid absolute URL.");
    }

    if (
        !["http:", "https:"].includes(apiBaseUrl.protocol) ||
        !apiBaseUrl.pathname.replace(/\/+$/, "").endsWith("/api") ||
        (config.isProduction && apiBaseUrl.protocol !== "https:")
    ) {
        throw new Error("Frontend API configuration must use a valid /api URL and HTTPS in production.");
    }

    const base = `${apiBaseUrl.origin}${apiBaseUrl.pathname.replace(/\/+$/, "")}`;
    window.apiUrl = (path) => {
        if (typeof path !== "string" || !path.startsWith("/")) {
            throw new Error("API paths must start with a slash.");
        }
        return `${base}${path}`;
    };
})();
