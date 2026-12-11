require("dotenv").config();

const express = require("express");
const cors = require("cors");
const fs = require("fs");
const path = require("path");
const campaignRouter = require("./routes/campaign");
const sendTestRouter = require("./routes/sendTest");
const webhookRouter = require("./routes/webhook.routes");
const leadsRouter = require("./routes/leads");
const templatesRouter = require("./routes/templates");
const settingsRouter = require("./routes/settings");
const audiencesRouter = require("./routes/audiences");
const authRouter = require("./routes/auth");
const { requireAuth } = require("./middleware/auth");

const app = express();
const frontendDistPath = path.join(process.cwd(), "frontend", "dist");
const allowedOrigins = (process.env.CORS_ALLOWED_ORIGINS || "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

const corsOptions = {
  origin(origin, callback) {
    if (!origin) {
      callback(null, true);
      return;
    }

    if (allowedOrigins.length === 0 || allowedOrigins.includes(origin)) {
      callback(null, true);
      return;
    }

    callback(new Error(`CORS blocked for origin: ${origin}`));
  },
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"],
  credentials: true
};

app.use(cors(corsOptions));
app.options("*", cors(corsOptions));
app.use(express.json());

app.get("/", (req, res) => {
  res.status(200).send("Server running");
});

app.use("/auth", authRouter);
app.use("/webhook", webhookRouter);
app.use("/campaign", requireAuth, campaignRouter);
app.use("/send-test", requireAuth, sendTestRouter);
app.use("/leads", requireAuth, leadsRouter);
app.use("/templates", requireAuth, templatesRouter);
app.use("/settings", requireAuth, settingsRouter);
app.use("/audiences", requireAuth, audiencesRouter);

const API_PREFIXES = [
  "/auth",
  "/campaign",
  "/send-test",
  "/webhook",
  "/leads",
  "/templates",
  "/settings",
  "/audiences"
];

if (fs.existsSync(frontendDistPath)) {
  app.use(express.static(frontendDistPath));

  app.get("*", (req, res, next) => {
    const isApiRoute =
      req.path === "/" ||
      API_PREFIXES.some(
        (prefix) => req.path === prefix || req.path.startsWith(`${prefix}/`)
      );
    if (isApiRoute) {
      return next();
    }

    return res.sendFile(path.join(frontendDistPath, "index.html"));
  });
}

app.use((err, req, res, next) => {
  if (!err) return next();
  if (err.code === "LIMIT_FILE_SIZE") {
    return res.status(413).json({
      success: false,
      error: "Uploaded file exceeds 5 MB limit"
    });
  }
  if (err instanceof SyntaxError && err.status === 400 && "body" in err) {
    return res.status(400).json({
      success: false,
      error: "Malformed JSON request body"
    });
  }
  const statusCode =
    Number.isInteger(err.statusCode) && err.statusCode >= 400
      ? err.statusCode
      : err.message && err.message.startsWith("CORS blocked")
        ? 403
        : 500;
  return res.status(statusCode).json({
    success: false,
    error: err.message || "Internal server error"
  });
});

module.exports = app;
