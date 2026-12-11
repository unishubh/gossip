const {
  sendCampaignMessage,
  sendWhatsAppMessage,
  WhatsAppApiError
} = require("../services/messageService");
const { getWorkspaceSettings } = require("../services/settingsService");

async function sendTestMessage(req, res) {
  try {
    const body = req.body || {};
    const settings = getWorkspaceSettings();

    let result;
    if (
      body.type === "template" &&
      (body.headerConfig || body.buttonConfig || body.parameterFormat)
    ) {
      if (
        body.headerConfig !== undefined &&
        body.headerConfig !== null &&
        (typeof body.headerConfig !== "object" || Array.isArray(body.headerConfig))
      ) {
        return res.status(400).json({
          success: false,
          error: "headerConfig must be a JSON object"
        });
      }
      if (
        body.buttonConfig !== undefined &&
        body.buttonConfig !== null &&
        !Array.isArray(body.buttonConfig)
      ) {
        return res.status(400).json({
          success: false,
          error: "buttonConfig must be an array"
        });
      }

      const bodyComp = Array.isArray(body.components)
        ? body.components.find((c) => c && c.type === "body")
        : null;
      const bodyParams = Array.isArray(bodyComp?.parameters)
        ? bodyComp.parameters.map((p) => (p && p.text !== undefined ? p.text : ""))
        : Array.isArray(body.params)
          ? body.params
          : [];
      const paramNames = Array.isArray(body.paramNames)
        ? body.paramNames
        : Array.isArray(bodyComp?.parameters)
          ? bodyComp.parameters.map((p) => (p && p.parameter_name) || "")
          : [];

      result = await sendCampaignMessage({
        phoneNumber: body.to,
        templateName: body.templateName,
        languageCode: body.languageCode,
        parameterFormat: body.parameterFormat || "POSITIONAL",
        paramNames,
        params: bodyParams,
        headerConfig: body.headerConfig || null,
        buttonConfig: body.buttonConfig || null,
        defaultCountryCode: settings.defaultCountryCode
      });
    } else {
      const normalizedBody =
        body.type === "text" && typeof body.text === "string"
          ? { ...body, text: { body: body.text } }
          : body;
      result = await sendWhatsAppMessage({
        ...normalizedBody,
        defaultCountryCode: settings.defaultCountryCode
      });
    }

    return res.status(200).json({
      success: true,
      data: result
    });
  } catch (error) {
    const statusCode =
      error instanceof WhatsAppApiError ? error.statusCode : 500;

    return res.status(statusCode).json({
      success: false,
      error: error.message || "Failed to send WhatsApp message",
      details: error.details || null
    });
  }
}

module.exports = {
  sendTestMessage
};
