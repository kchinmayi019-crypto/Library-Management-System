const path = require("node:path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });

const { writeFrontendRuntimeConfig } = require("../config/frontendConfig");

try {
    writeFrontendRuntimeConfig();
    console.log("Generated frontend/runtime-config.js.");
} catch (error) {
    console.error(`Frontend configuration error: ${error.message}`);
    process.exitCode = 1;
}
