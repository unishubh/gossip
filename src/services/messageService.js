const {
  sendWhatsAppMessage,
  WhatsAppApiError
} = require("./whatsappService");

async function sendCampaignMessage({
  phoneNumber,
  templateName,
  languageCode,
  params,
  parameterFormat = "POSITIONAL",
  paramNames = []
}) {
  const safeParams = Array.isArray(params) ? params : [];
  const isNamed =
    String(parameterFormat || "POSITIONAL").toUpperCase() === "NAMED";

  const components =
    safeParams.length > 0
      ? [
          {
            type: "body",
            parameters: safeParams.map((param, idx) => {
              const entry = {
                type: "text",
                text: param === undefined || param === null ? "" : String(param)
              };
              if (isNamed && paramNames[idx]) {
                entry.parameter_name = paramNames[idx];
              }
              return entry;
            })
          }
        ]
      : undefined;

  return sendWhatsAppMessage({
    to: phoneNumber,
    type: "template",
    templateName,
    languageCode,
    components
  });
}

module.exports = {
  sendCampaignMessage,
  sendWhatsAppMessage,
  WhatsAppApiError
};
