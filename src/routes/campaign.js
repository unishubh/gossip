const express = require("express");
const {
  createCampaignFromUpload,
  previewCampaignCsv,
  getCampaignStatus,
  listCampaignsHandler,
  getCampaignRecordsHandler,
  listAllCampaignRecordsHandler
} = require("../controllers/campaignController");
const { upload, memoryUpload } = require("../middleware/upload");

const router = express.Router();

router.post("/", upload.single("file"), createCampaignFromUpload);
router.post("/preview", memoryUpload.single("file"), previewCampaignCsv);
router.get("/", listCampaignsHandler);
router.get("/records", listAllCampaignRecordsHandler);
router.get("/:id/records", getCampaignRecordsHandler);
router.get("/:id", getCampaignStatus);

module.exports = router;
