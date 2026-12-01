require("dotenv").config();

const app = require("./app");
const db = require("./config/db");
const { initDatabase } = require("./services/dbService");
const { ensureLeadsCsvFile } = require("./services/leadService");

const PORT = process.env.PORT || 3000;
const requiredEnvVars = [
  "WHATSAPP_ACCESS_TOKEN",
  "PHONE_NUMBER_ID",
  "WEBHOOK_VERIFY_TOKEN"
];

const missingEnvVars = requiredEnvVars.filter((key) => !process.env[key]);

if (missingEnvVars.length > 0) {
  console.warn(
    `Startup warning: missing environment variables: ${missingEnvVars.join(", ")}`
  );
}

if (!process.env.WABA_ID && !process.env.WHATSAPP_BUSINESS_ACCOUNT_ID) {
  console.warn(
    "Startup warning: WABA_ID is not set (required to fetch approved templates)"
  );
}

initDatabase();
ensureLeadsCsvFile();

const server = app.listen(PORT, () => {
  console.log(`Server running on ${PORT}`);
});

function gracefulShutdown(signal) {
  console.log(`Received ${signal}, closing server and SQLite database...`);
  server.close(() => {
    try {
      db.close();
    } catch (err) {
      console.error("Error closing SQLite database:", err.message);
    }
    process.exit(0);
  });
}

process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));
