const express = require("express");
const {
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
} = require("../controllers/campaignController");
const { memoryUpload } = require("../middleware/upload");

const router = express.Router();

router.post("/", memoryUpload.single("file"), createCampaignFromUpload);
router.post("/preview", memoryUpload.single("file"), previewCampaignCsv);
router.get("/", listCampaignsHandler);
router.get("/records", listAllCampaignRecordsHandler);
router.post("/:id/pause", pauseCampaignHandler);
router.post("/:id/cancel", cancelCampaignHandler);
router.post("/:id/resume", resumeCampaignHandler);
router.post("/:id/retry-failed", retryFailedCampaignHandler);
router.get("/:id/export", exportCampaignReportHandler);
router.get("/:id/records", getCampaignRecordsHandler);
router.get("/:id", getCampaignStatus);
router.delete("/:id", deleteCampaignHandler);

module.exports = router;
