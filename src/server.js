require("dotenv").config();

const app = require("./app");
const db = require("./config/db");
const { initDatabase } = require("./services/dbService");
const { ensureLeadsCsvFile } = require("./services/leadService");
const { recoverInterruptedCampaigns } = require("./services/campaignService");
const {
  hydrateCampaignsFromSheet,
  flushCampaignSheetQueue
} = require("./services/campaignSheetService");
const { drainQueue } = require("./services/queueService");
const { startScheduler, stopScheduler } = require("./services/schedulerService");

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

let server;
let isShuttingDown = false;

async function startServer() {
  initDatabase();
  ensureLeadsCsvFile();
  await hydrateCampaignsFromSheet();
  recoverInterruptedCampaigns();

  server = app.listen(PORT, () => {
    console.log(`Server running on ${PORT}`);
  });
  startScheduler();
}

startServer().catch((err) => {
  console.error("Server startup failed:", err.stack || err);
  process.exit(1);
});

async function gracefulShutdown(signal) {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;
  console.log(`Received ${signal}, initiating graceful shutdown...`);
  stopScheduler();

  const stopHttpServer = () =>
    new Promise((resolve) => {
      if (!server) {
        resolve();
        return;
      }
      server.close(() => resolve());
    });

  await stopHttpServer();

  try {
    await drainQueue();
  } catch (err) {
    console.error("Error draining campaign queue:", err.message);
  }

  try {
    await flushCampaignSheetQueue();
  } catch (err) {
    console.error("Error flushing campaign Google Sheet queue:", err.message);
  }

  try {
    db.close();
  } catch (err) {
    console.error("Error closing SQLite database:", err.message);
  }
  process.exit(0);
}

process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));
