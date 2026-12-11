const express = require("express");
const {
  getWorkspaceSettings,
  updateWorkspaceSettings
} = require("../services/settingsService");

const router = express.Router();

router.get("/", (req, res) => {
  return res.status(200).json({
    success: true,
    data: getWorkspaceSettings()
  });
});

router.put("/", (req, res) => {
  try {
    const updated = updateWorkspaceSettings(req.body);
    return res.status(200).json({
      success: true,
      data: updated
    });
  } catch (error) {
    return res.status(400).json({
      success: false,
      error: error.message || "Invalid workspace settings"
    });
  }
});

module.exports = router;
