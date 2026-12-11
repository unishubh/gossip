const { readFile, unlink } = require("fs/promises");

const { transaction } = require("../services/dbService");
const {
  createCampaign,
  getCampaignByIdSync,
  getCampaignById,
  listCampaigns,
  getCampaignSummary,
  recomputeCampaignMetrics,
  deleteCampaignById,
  getRawCampaignRecipients,
  updateCampaignConfigs,
  transitionCampaignStatus
} = require("../services/campaignService");
const { logMessageResult } = require("../services/logService");
const {
  enqueueCampaignMessages,
  pauseCampaignQueue,
  cancelCampaignQueue
} = require("../services/queueService");
const {
  createCampaignRecipientRecords,
  getCampaignRecords,
  getQueuedRecipientsForCampaign,
  requeueFailedRecipientsSync,
  listAllCampaignRecords
} = require("../services/campaignRecordService");
const {
  tombstoneRowsInSheet,
  enqueueCampaignSheetUpsert
} = require("../services/campaignSheetService");
const { validateMediaHttpsUrl } = require("../utils/mediaUrl");
const { getWorkspaceSettings } = require("../services/settingsService");
const { getAudienceById, createAudience } = require("../services/audienceService");
const { parseCampaignCsvFile } = require("../utils/csv.parser");

function createBadRequestError(message) {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseStrictJsonField(value, fallback, fieldName) {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }
  if (typeof value === "object") {
    return value;
  }
  if (typeof value !== "string") {
    throw createBadRequestError(`${fieldName} must be valid JSON`);
  }
  try {
    return JSON.parse(value);
  } catch (e) {
    throw createBadRequestError(`${fieldName} contains malformed JSON`);
  }
}

function parseCsvSchemaOptions(body = {}) {
  const parameterFormat =
    typeof body.parameterFormat === "string" && body.parameterFormat.trim()
      ? body.parameterFormat.trim().toUpperCase()
      : "POSITIONAL";
  if (!["POSITIONAL", "NAMED"].includes(parameterFormat)) {
    throw createBadRequestError("parameterFormat must be POSITIONAL or NAMED");
  }

  const parsedParamNames = parseStrictJsonField(
    body.paramNames,
    [],
    "paramNames"
  );
  if (!Array.isArray(parsedParamNames)) {
    throw createBadRequestError("paramNames must be an array");
  }
  const paramNames = parsedParamNames.map((name) =>
    name === undefined || name === null ? "" : String(name)
  );

  const rawExpected = body.expectedParamCount;
  let expectedParamCount;
  if (rawExpected !== undefined && rawExpected !== null && rawExpected !== "") {
    const parsedNum = Number(rawExpected);
    if (!Number.isInteger(parsedNum) || parsedNum < 0) {
      throw createBadRequestError(
        "expectedParamCount must be a non-negative integer"
      );
    }
    expectedParamCount = parsedNum;
  }

  return {
    parameterFormat,
    paramNames,
    expectedParamCount,
    hasExpectedSchema: expectedParamCount !== undefined
  };
}

function validateHeaderAndButtonConfig(
  headerConfig,
  buttonConfig,
  parameterFormat = "POSITIONAL"
) {
  if (headerConfig !== null && headerConfig !== undefined) {
    if (!isPlainObject(headerConfig)) {
      throw createBadRequestError("headerConfig must be a JSON object");
    }
    if (headerConfig.format !== undefined && headerConfig.format !== null) {
      const fmt = String(headerConfig.format).trim().toUpperCase();
      const allowedFormats = ["NONE", "TEXT", "IMAGE", "VIDEO", "DOCUMENT"];
      if (!allowedFormats.includes(fmt)) {
        throw createBadRequestError(`Unsupported header format: ${fmt}`);
      }
      if (["IMAGE", "VIDEO", "DOCUMENT"].includes(fmt)) {
        try {
          validateMediaHttpsUrl(headerConfig.mediaLink);
        } catch (err) {
          throw createBadRequestError(err.message);
        }
      }
      if (fmt === "TEXT" && headerConfig.text !== undefined) {
        const textVal = String(headerConfig.text ?? "").trim();
        if (!textVal) {
          throw createBadRequestError(
            "headerConfig.text is required when header format is TEXT"
          );
        }
        if (
          parameterFormat === "NAMED" &&
          !(typeof headerConfig.paramKey === "string" && headerConfig.paramKey.trim())
        ) {
          throw createBadRequestError(
            "headerConfig.paramKey is required for NAMED TEXT headers"
          );
        }
      }
    }
  }

  if (buttonConfig !== null && buttonConfig !== undefined) {
    if (!Array.isArray(buttonConfig)) {
      throw createBadRequestError("buttonConfig must be an array");
    }
    for (const btn of buttonConfig) {
      if (!isPlainObject(btn)) {
        throw createBadRequestError("Each buttonConfig entry must be an object");
      }
      const subType = String(btn.subType || "url").trim().toLowerCase();
      if (subType !== "url") {
        throw createBadRequestError(`Unsupported button subType: ${subType}`);
      }
      const index = Number(btn.index);
      if (!Number.isInteger(index) || index < 0 || index > 9) {
        throw createBadRequestError(
          "Button index must be an integer between 0 and 9"
        );
      }
    }
  }
}

function escapeCsvFormulaCell(value) {
  const raw = value === null || value === undefined ? "" : String(value);
  const safe = /^\s*[=+\-@\t\r\n]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

function withErrorBoundary(handler) {
  return async (req, res) => {
    try {
      return await handler(req, res);
    } catch (error) {
      const statusCode =
        Number.isInteger(error?.statusCode) && error.statusCode >= 400
          ? error.statusCode
          : 500;
      return res.status(statusCode).json({
        success: false,
        error: error?.message || "Internal server error"
      });
    }
  };
}

async function readUploadedFileText(file) {
  if (file.buffer) {
    return file.buffer.toString("utf8");
  }
  return readFile(file.path, "utf8");
}

const createCampaignFromUpload = withErrorBoundary(async (req, res) => {
  try {
    const templateName =
      typeof req.body?.templateName === "string"
        ? req.body.templateName.trim()
        : "";
    const languageCode =
      typeof req.body?.languageCode === "string" && req.body.languageCode.trim()
        ? req.body.languageCode.trim()
        : "en_US";
    const { parameterFormat, paramNames, expectedParamCount, hasExpectedSchema } =
      parseCsvSchemaOptions(req.body);
    const headerConfig = parseStrictJsonField(
      req.body?.headerConfig,
      null,
      "headerConfig"
    );
    const buttonConfig = parseStrictJsonField(
      req.body?.buttonConfig,
      null,
      "buttonConfig"
    );
    const audienceIdInput =
      typeof req.body?.audienceId === "string" ? req.body.audienceId.trim() : "";
    const saveAudienceName =
      typeof req.body?.saveAudienceName === "string"
        ? req.body.saveAudienceName.trim()
        : "";
    const hasScheduledAtInput =
      req.body?.scheduledAt !== undefined &&
      req.body?.scheduledAt !== null &&
      req.body?.scheduledAt !== "";

    if (!templateName) {
      return res.status(400).json({
        success: false,
        error: "templateName is required"
      });
    }

    if (!req.file && !audienceIdInput) {
      return res.status(400).json({
        success: false,
        error: "CSV file or saved audienceId is required"
      });
    }

    let scheduledAt = null;
    if (hasScheduledAtInput) {
      if (typeof req.body.scheduledAt !== "string") {
        return res.status(400).json({
          success: false,
          error: "scheduledAt must be an ISO date/time string"
        });
      }
      const parsedDate = new Date(req.body.scheduledAt.trim());
      if (Number.isNaN(parsedDate.getTime())) {
        return res.status(400).json({
          success: false,
          error: "scheduledAt must be a valid date/time"
        });
      }
      if (parsedDate.getTime() < Date.now()) {
        return res.status(400).json({
          success: false,
          error: "scheduledAt must be in the future"
        });
      }
      scheduledAt = parsedDate.toISOString();
    }

    validateHeaderAndButtonConfig(headerConfig, buttonConfig, parameterFormat);
    const settings = getWorkspaceSettings();

    let total = 0;
    let validRows = [];
    let invalidRows = [];
    let resolvedAudienceId = null;

    if (req.file) {
      const fileContent = await readUploadedFileText(req.file);
      const parsed = parseCampaignCsvFile(fileContent, {
        parameterFormat,
        paramNames,
        expectedParamCount,
        hasExpectedSchema,
        defaultCountryCode: settings.defaultCountryCode
      });

      if (parsed.missingColumns.length > 0) {
        return res.status(400).json({
          success: false,
          error: `Missing required CSV column(s): ${parsed.missingColumns.join(", ")}`,
          missingColumns: parsed.missingColumns
        });
      }

      total = parsed.total;
      validRows = parsed.validRows;
      invalidRows = parsed.invalidRows;

      if (saveAudienceName && validRows.length > 0) {
        const savedAudience = createAudience({
          name: saveAudienceName,
          contacts: validRows,
          defaultCountryCode: settings.defaultCountryCode
        });
        resolvedAudienceId = savedAudience.id;
      }
    } else {
      const audience = getAudienceById(audienceIdInput);
      if (!audience) {
        return res.status(404).json({
          success: false,
          error: "Saved audience not found"
        });
      }
      resolvedAudienceId = audience.id;
      validRows = audience.contacts.map((c) => ({
        phone: c.phone,
        params: c.params
      }));
      total = validRows.length;
    }

    if (total === 0) {
      return res.status(400).json({
        success: false,
        error: "Audience has no contact rows"
      });
    }

    const effectiveScheduledAt = validRows.length > 0 ? scheduledAt : null;
    const initialStatus =
      effectiveScheduledAt && validRows.length > 0
        ? "scheduled"
        : validRows.length > 0
          ? "processing"
          : "completed";

    const campaign = await createCampaign({
      templateName,
      languageCode,
      parameterFormat,
      paramNames,
      headerConfig,
      buttonConfig,
      audienceId: resolvedAudienceId,
      scheduledAt: effectiveScheduledAt,
      total,
      queued: validRows.length,
      status: initialStatus
    });

    createCampaignRecipientRecords({
      campaignId: campaign.id,
      templateName,
      languageCode,
      campaignCreatedAt: campaign.createdAt,
      validRows,
      invalidRows
    });

    for (const invalidMessage of invalidRows) {
      await logMessageResult({
        campaignId: campaign.id,
        phoneNumber: invalidMessage.phone,
        status: "invalid",
        templateName,
        languageCode,
        params: invalidMessage.params,
        reason: invalidMessage.reason,
        row: invalidMessage.row
      });
    }

    recomputeCampaignMetrics(campaign.id);

    if (initialStatus === "processing" && validRows.length > 0) {
      enqueueCampaignMessages({
        campaignId: campaign.id,
        templateName,
        languageCode,
        parameterFormat,
        paramNames,
        headerConfig,
        buttonConfig,
        rows: validRows
      });
    }

    return res.status(202).json({
      success: true,
      campaignId: campaign.id,
      status:
        initialStatus === "scheduled"
          ? "scheduled"
          : initialStatus === "completed"
            ? "completed"
            : "started",
      scheduledAt: effectiveScheduledAt
    });
  } finally {
    if (req.file?.path) {
      await unlink(req.file.path).catch(() => {});
    }
  }
});

const previewCampaignCsv = withErrorBoundary(async (req, res) => {
  if (!req.file || (!req.file.buffer && !req.file.path)) {
    return res.status(400).json({
      success: false,
      error: "CSV file is required"
    });
  }

  const { parameterFormat, paramNames, expectedParamCount, hasExpectedSchema } =
    parseCsvSchemaOptions(req.body);
  const settings = getWorkspaceSettings();
  const fileContent = await readUploadedFileText(req.file);
  const parsed = parseCampaignCsvFile(fileContent, {
    parameterFormat,
    paramNames,
    expectedParamCount,
    hasExpectedSchema,
    defaultCountryCode: settings.defaultCountryCode
  });

  return res.status(200).json({
    success: true,
    data: {
      total: parsed.total,
      validCount: parsed.validRows.length,
      invalidCount: parsed.invalidRows.length,
      hasHeaderRow: parsed.hasHeaderRow,
      headers: parsed.headers,
      headerWarning: parsed.headerWarning,
      missingColumns: parsed.missingColumns,
      firstRow: parsed.validRows[0] || null,
      invalidRows: parsed.invalidRows.slice(0, 500)
    }
  });
});

const getCampaignStatus = withErrorBoundary(async (req, res) => {
  const campaign = await getCampaignById(req.params.id);

  if (!campaign) {
    return res.status(404).json({
      success: false,
      error: "Campaign not found"
    });
  }

  return res.status(200).json({
    success: true,
    data: campaign
  });
});

const listCampaignsHandler = withErrorBoundary(async (req, res) => {
  const campaigns = await listCampaigns();
  const summary = getCampaignSummary();

  return res.status(200).json({
    success: true,
    data: campaigns,
    summary
  });
});

const getCampaignRecordsHandler = withErrorBoundary(async (req, res) => {
  const campaign = await getCampaignById(req.params.id);

  if (!campaign) {
    return res.status(404).json({
      success: false,
      error: "Campaign not found"
    });
  }

  const records = getCampaignRecords(campaign.id);

  return res.status(200).json({
    success: true,
    data: records
  });
});

const listAllCampaignRecordsHandler = withErrorBoundary(async (req, res) => {
  const records = listAllCampaignRecords();

  return res.status(200).json({
    success: true,
    data: records
  });
});

const pauseCampaignHandler = withErrorBoundary(async (req, res) => {
  const updated = pauseCampaignQueue(req.params.id);
  if (!updated) {
    const existing = await getCampaignById(req.params.id);
    if (!existing) {
      return res.status(404).json({ success: false, error: "Campaign not found" });
    }
    return res.status(409).json({
      success: false,
      error: `Cannot pause campaign in "${existing.status}" state`
    });
  }

  return res.status(200).json({
    success: true,
    data: updated
  });
});

const cancelCampaignHandler = withErrorBoundary(async (req, res) => {
  const updated = cancelCampaignQueue(req.params.id);
  if (!updated) {
    const existing = await getCampaignById(req.params.id);
    if (!existing) {
      return res.status(404).json({ success: false, error: "Campaign not found" });
    }
    return res.status(409).json({
      success: false,
      error: `Cannot cancel campaign in "${existing.status}" state`
    });
  }

  return res.status(200).json({
    success: true,
    data: updated
  });
});

const resumeCampaignHandler = withErrorBoundary(async (req, res) => {
  const existing = await getCampaignById(req.params.id);
  if (!existing) {
    return res.status(404).json({ success: false, error: "Campaign not found" });
  }

  const hasHeaderOverride =
    req.body?.headerConfig !== undefined &&
    req.body?.headerConfig !== null &&
    req.body?.headerConfig !== "";
  const hasButtonOverride =
    req.body?.buttonConfig !== undefined &&
    req.body?.buttonConfig !== null &&
    req.body?.buttonConfig !== "";

  const overrideHeader = hasHeaderOverride
    ? parseStrictJsonField(req.body.headerConfig, null, "headerConfig")
    : undefined;
  const overrideButton = hasButtonOverride
    ? parseStrictJsonField(req.body.buttonConfig, null, "buttonConfig")
    : undefined;

  if (hasHeaderOverride || hasButtonOverride) {
    validateHeaderAndButtonConfig(
      overrideHeader ?? null,
      overrideButton ?? null,
      existing.parameterFormat
    );
  }

  const claimed = transitionCampaignStatus(
    req.params.id,
    ["paused", "interrupted"],
    "processing"
  );
  if (!claimed) {
    const current = await getCampaignById(req.params.id);
    return res.status(409).json({
      success: false,
      error: `Cannot resume campaign in "${current?.status || existing.status}" state`
    });
  }

  let effectiveCampaign = claimed;
  if (hasHeaderOverride || hasButtonOverride) {
    effectiveCampaign =
      updateCampaignConfigs(claimed.id, {
        ...(hasHeaderOverride ? { headerConfig: overrideHeader } : {}),
        ...(hasButtonOverride ? { buttonConfig: overrideButton } : {})
      }) || claimed;
  }

  const queuedRows = getQueuedRecipientsForCampaign(effectiveCampaign.id);
  if (queuedRows.length === 0) {
    const recomputed = recomputeCampaignMetrics(effectiveCampaign.id);
    return res.status(200).json({
      success: true,
      data: recomputed,
      resumedCount: 0
    });
  }

  enqueueCampaignMessages({
    campaignId: effectiveCampaign.id,
    templateName: effectiveCampaign.templateName,
    languageCode: effectiveCampaign.languageCode,
    parameterFormat: effectiveCampaign.parameterFormat,
    paramNames: effectiveCampaign.paramNames,
    headerConfig: effectiveCampaign.headerConfig,
    buttonConfig: effectiveCampaign.buttonConfig,
    rows: queuedRows
  });

  return res.status(200).json({
    success: true,
    data: effectiveCampaign,
    resumedCount: queuedRows.length
  });
});

const retryFailedCampaignHandler = withErrorBoundary(async (req, res) => {
  const existing = await getCampaignById(req.params.id);
  if (!existing) {
    return res.status(404).json({ success: false, error: "Campaign not found" });
  }

  const hasHeaderOverride =
    req.body?.headerConfig !== undefined &&
    req.body?.headerConfig !== null &&
    req.body?.headerConfig !== "";
  const hasButtonOverride =
    req.body?.buttonConfig !== undefined &&
    req.body?.buttonConfig !== null &&
    req.body?.buttonConfig !== "";

  const overrideHeader = hasHeaderOverride
    ? parseStrictJsonField(req.body.headerConfig, null, "headerConfig")
    : undefined;
  const overrideButton = hasButtonOverride
    ? parseStrictJsonField(req.body.buttonConfig, null, "buttonConfig")
    : undefined;

  if (hasHeaderOverride || hasButtonOverride) {
    validateHeaderAndButtonConfig(
      overrideHeader ?? null,
      overrideButton ?? null,
      existing.parameterFormat
    );
  }

  const allowedRetryStates = ["completed", "paused", "interrupted", "cancelled"];
  const outcome = transaction(() => {
    const current = getCampaignByIdSync(req.params.id);
    if (!current) {
      return { status: "NOT_FOUND" };
    }
    if (!allowedRetryStates.includes(current.status)) {
      return { status: "CONFLICT", currentStatus: current.status };
    }

    const retriedRaw = requeueFailedRecipientsSync(current.id);
    if (retriedRaw.length === 0) {
      return { status: "NO_FAILED" };
    }

    if (hasHeaderOverride || hasButtonOverride) {
      updateCampaignConfigs(current.id, {
        ...(hasHeaderOverride ? { headerConfig: overrideHeader } : {}),
        ...(hasButtonOverride ? { buttonConfig: overrideButton } : {})
      });
    }

    transitionCampaignStatus(current.id, allowedRetryStates, "processing");
    const updated = recomputeCampaignMetrics(current.id);
    const queuedRows = getQueuedRecipientsForCampaign(current.id);

    return {
      status: "READY",
      campaign: updated,
      retriedRaw,
      retriedCount: retriedRaw.length,
      queuedRows
    };
  })();

  if (outcome.status === "NOT_FOUND") {
    return res.status(404).json({ success: false, error: "Campaign not found" });
  }
  if (outcome.status === "CONFLICT") {
    return res.status(409).json({
      success: false,
      error: `Cannot retry failed recipients while campaign is "${outcome.currentStatus}"`
    });
  }
  if (outcome.status === "NO_FAILED") {
    return res.status(400).json({
      success: false,
      error: "No failed recipients available to retry"
    });
  }

  if (Array.isArray(outcome.retriedRaw) && outcome.retriedRaw.length > 0) {
    enqueueCampaignSheetUpsert(outcome.retriedRaw);
  }

  enqueueCampaignMessages({
    campaignId: outcome.campaign.id,
    templateName: outcome.campaign.templateName,
    languageCode: outcome.campaign.languageCode,
    parameterFormat: outcome.campaign.parameterFormat,
    paramNames: outcome.campaign.paramNames,
    headerConfig: outcome.campaign.headerConfig,
    buttonConfig: outcome.campaign.buttonConfig,
    rows: outcome.queuedRows
  });

  return res.status(200).json({
    success: true,
    data: outcome.campaign,
    retriedCount: outcome.retriedCount
  });
});

const deleteCampaignHandler = withErrorBoundary(async (req, res) => {
  const existing = await getCampaignById(req.params.id);
  if (!existing) {
    return res.status(404).json({ success: false, error: "Campaign not found" });
  }
  if (existing.status === "processing") {
    return res.status(409).json({
      success: false,
      error: "Pause or cancel an active campaign before deleting it"
    });
  }

  const rawRecipients = getRawCampaignRecipients(existing.id);
  try {
    await tombstoneRowsInSheet(rawRecipients);
  } catch (error) {
    return res.status(502).json({
      success: false,
      error:
        error?.message || "Failed to sync campaign deletion to Google Sheet"
    });
  }

  const result = deleteCampaignById(existing.id);
  if (!result.deleted) {
    if (result.reason === "NOT_FOUND") {
      return res.status(404).json({ success: false, error: "Campaign not found" });
    }
    return res.status(409).json({
      success: false,
      error: "Pause or cancel an active campaign before deleting it"
    });
  }

  return res.status(200).json({
    success: true
  });
});

const exportCampaignReportHandler = withErrorBoundary(async (req, res) => {
  const campaign = await getCampaignById(req.params.id);
  if (!campaign) {
    return res.status(404).json({ success: false, error: "Campaign not found" });
  }

  const records = getCampaignRecords(campaign.id);
  const headers = [
    "Phone",
    "Params",
    "Status",
    "Message ID",
    "Retries",
    "Error Reason",
    "Updated At"
  ];
  const lines = [headers.map(escapeCsvFormulaCell).join(",")];

  for (const rec of records) {
    lines.push(
      [
        rec.phone,
        Array.isArray(rec.params) ? rec.params.join(" | ") : "",
        rec.status,
        rec.messageId || "",
        rec.retryCount ?? 0,
        rec.errorReason || "",
        rec.updatedAt || rec.createdAt || ""
      ]
        .map(escapeCsvFormulaCell)
        .join(",")
    );
  }

  const safeIdSlug =
    String(campaign.id || "campaign")
      .slice(0, 8)
      .replace(/[^a-zA-Z0-9_-]/g, "") || "campaign";

  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="campaign_${safeIdSlug}_report.csv"`
  );

  return res.status(200).send(`\uFEFF${lines.join("\n")}\n`);
});

module.exports = {
  createCampaignFromUpload,
  previewCampaignCsv,
  getCampaignStatus,
  listCampaignsHandler,
  getCampaignRecordsHandler,
  listAllCampaignRecordsHandler,
  pauseCampaignHandler,
  cancelCampaignHandler,
  resumeCampaignHandler,
  retryFailedCampaignHandler,
  deleteCampaignHandler,
  exportCampaignReportHandler
};
