const express = require("express");
const { listApprovedTemplates } = require("../controllers/templateController");

const router = express.Router();

router.get("/", listApprovedTemplates);

module.exports = router;
