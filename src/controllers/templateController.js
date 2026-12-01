const {
  fetchApprovedTemplates,
  WhatsAppApiError
} = require("../services/whatsappService");

async function listApprovedTemplates(req, res) {
  try {
    const templates = await fetchApprovedTemplates();

    return res.status(200).json({
      success: true,
      data: templates
    });
  } catch (error) {
    const statusCode =
      error instanceof WhatsAppApiError ? error.statusCode : 500;

    return res.status(statusCode).json({
      success: false,
      error: error.message || "Failed to fetch approved templates",
      details: error.details || null
    });
  }
}

module.exports = {
  listApprovedTemplates
};
