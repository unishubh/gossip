const express = require("express");
const { memoryUpload } = require("../middleware/upload");
const { parseCampaignCsvFile } = require("../utils/csv.parser");
const { getWorkspaceSettings } = require("../services/settingsService");
const {
  listAudiences,
  getAudienceById,
  createAudience,
  deleteAudienceById
} = require("../services/audienceService");

const router = express.Router();

router.get("/", (req, res) => {
  return res.status(200).json({
    success: true,
    data: listAudiences()
  });
});

router.get("/:id", (req, res) => {
  const audience = getAudienceById(req.params.id);
  if (!audience) {
    return res.status(404).json({
      success: false,
      error: "Audience not found"
    });
  }
  return res.status(200).json({
    success: true,
    data: audience
  });
});

router.post("/", memoryUpload.single("file"), (req, res) => {
  try {
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    let contacts = Array.isArray(req.body?.contacts) ? req.body.contacts : null;

    if (req.file && req.file.buffer) {
      const settings = getWorkspaceSettings();
      const parsed = parseCampaignCsvFile(req.file.buffer.toString("utf8"), {
        defaultCountryCode: settings.defaultCountryCode,
        includeAllColumns: true
      });
      contacts = parsed.validRows;
    }

    const created = createAudience({ name, contacts: contacts || [] });
    return res.status(201).json({
      success: true,
      data: created
    });
  } catch (error) {
    return res.status(400).json({
      success: false,
      error: error.message || "Failed to save audience"
    });
  }
});

router.delete("/:id", (req, res) => {
  const deleted = deleteAudienceById(req.params.id);
  if (!deleted) {
    return res.status(404).json({
      success: false,
      error: "Audience not found"
    });
  }
  return res.status(200).json({
    success: true
  });
});

module.exports = router;
