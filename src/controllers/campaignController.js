const { readFile } = require("fs/promises");

const {
  createCampaign,
  getCampaignById,
  listCampaigns,
  incrementCampaignFailed,
  setCampaignStatus
} = require("../services/campaignService");
const { logMessageResult } = require("../services/logService");
const { enqueueCampaignMessages } = require("../services/queueService");
const {
  createCampaignRecipientRecords,
  getCampaignRecords,
  listAllCampaignRecords
} = require("../services/campaignRecordService");
const { parseCampaignCsvFile } = require("../utils/csv.parser");

function parseJsonArrayField(value) {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string" || !value.trim()) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

async function createCampaignFromUpload(req, res) {
  if (!req.file) {
    return res.status(400).json({
      success: false,
      error: "CSV file is required"
    });
  }

  const templateName =
    typeof req.body.templateName === "string" ? req.body.templateName.trim() : "";
  const languageCode =
    typeof req.body.languageCode === "string" && req.body.languageCode.trim()
      ? req.body.languageCode.trim()
      : "en_US";
  const parameterFormat =
    typeof req.body.parameterFormat === "string" && req.body.parameterFormat.trim()
      ? req.body.parameterFormat.trim().toUpperCase()
      : "POSITIONAL";
  const paramNames = parseJsonArrayField(req.body.paramNames);
  const expectedParamCount =
    req.body.expectedParamCount !== undefined && req.body.expectedParamCount !== ""
      ? Number(req.body.expectedParamCount)
      : undefined;

  if (!templateName) {
    return res.status(400).json({
      success: false,
      error: "templateName is required"
    });
  }

  try {
    const fileContent = await readFile(req.file.path, "utf8");
    const { total, validRows, invalidRows } = parseCampaignCsvFile(
      fileContent,
      {
        parameterFormat,
        paramNames,
        expectedParamCount: Number.isFinite(expectedParamCount)
          ? expectedParamCount
          : undefined,
        hasExpectedSchema: req.body.expectedParamCount !== undefined
      }
    );

    if (total === 0) {
      return res.status(400).json({
        success: false,
        error: "CSV file has no data rows"
      });
    }

    const campaign = await createCampaign({
      templateName,
      total,
      queued: validRows.length,
      status: "processing"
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
      await incrementCampaignFailed(campaign.id);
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

    if (validRows.length > 0) {
      enqueueCampaignMessages({
        campaignId: campaign.id,
        templateName,
        languageCode,
        parameterFormat,
        paramNames,
        rows: validRows
      });
    } else {
      await setCampaignStatus(campaign.id, "completed");
      console.log(`[campaign ${campaign.id}] no valid messages to process`);
    }

    return res.status(202).json({
      campaignId: campaign.id,
      status: "started"
    });
  } catch (error) {
    return res.status(400).json({
      success: false,
      error: error.message || "Failed to parse CSV"
    });
  }
}

async function getCampaignStatus(req, res) {
  const campaign = await getCampaignById(req.params.id);

  if (!campaign) {
    return res.status(404).json({
      success: false,
      error: "Campaign not found"
    });
  }

  return res.status(200).json({
    success: true,
    data: {
      id: campaign.id,
      templateName: campaign.templateName,
      total: campaign.total,
      queued: campaign.queued,
      sent: campaign.sent,
      success: campaign.success,
      delivered: campaign.delivered,
      failed: campaign.failed,
      status: campaign.status
    }
  });
}

async function listCampaignsHandler(req, res) {
  const campaigns = await listCampaigns();

  return res.status(200).json({
    success: true,
    data: campaigns.map((campaign) => ({
      id: campaign.id,
      templateName: campaign.templateName,
      total: campaign.total,
      queued: campaign.queued,
      sent: campaign.sent,
      delivered: campaign.delivered,
      failed: campaign.failed,
      status: campaign.status,
      createdAt: campaign.createdAt
    }))
  });
}

async function getCampaignRecordsHandler(req, res) {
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
}

async function listAllCampaignRecordsHandler(req, res) {
  const records = listAllCampaignRecords();

  return res.status(200).json({
    success: true,
    data: records
  });
}

async function previewCampaignCsv(req, res) {
  if (!req.file || !req.file.buffer) {
    return res.status(400).json({
      success: false,
      error: "CSV file is required"
    });
  }

  const parameterFormat =
    typeof req.body?.parameterFormat === "string" && req.body.parameterFormat.trim()
      ? req.body.parameterFormat.trim().toUpperCase()
      : "POSITIONAL";
  const paramNames = parseJsonArrayField(req.body?.paramNames);
  const expectedParamCount =
    req.body?.expectedParamCount !== undefined && req.body.expectedParamCount !== ""
      ? Number(req.body.expectedParamCount)
      : undefined;

  try {
    const fileContent = req.file.buffer.toString("utf8");
    const parsed = parseCampaignCsvFile(fileContent, {
      parameterFormat,
      paramNames,
      expectedParamCount: Number.isFinite(expectedParamCount)
        ? expectedParamCount
        : undefined,
      hasExpectedSchema: req.body?.expectedParamCount !== undefined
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
        sampleInvalidRows: parsed.invalidRows.slice(0, 5)
      }
    });
  } catch (error) {
    return res.status(400).json({
      success: false,
      error: error.message || "Failed to parse CSV"
    });
  }
}

module.exports = {
  createCampaignFromUpload,
  previewCampaignCsv,
  getCampaignStatus,
  listCampaignsHandler,
  getCampaignRecordsHandler,
  listAllCampaignRecordsHandler
};
