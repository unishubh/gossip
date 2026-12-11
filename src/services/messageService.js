const {
  sendWhatsAppMessage,
  WhatsAppApiError
} = require("./whatsappService");
const { validateMediaHttpsUrl } = require("../utils/mediaUrl");

const MEDIA_HEADER_FORMATS = new Set(["IMAGE", "VIDEO", "DOCUMENT"]);

function buildHeaderComponent(headerConfig, isNamed) {
  if (!headerConfig || typeof headerConfig !== "object" || !headerConfig.format) {
    return null;
  }

  const format = String(headerConfig.format).toUpperCase();

  if (format === "TEXT") {
    const rawTextParam = headerConfig.textParam ?? headerConfig.text;
    const textParam =
      rawTextParam !== undefined && rawTextParam !== null
        ? String(rawTextParam).trim()
        : "";
    if (!textParam) {
      return null;
    }

    const paramEntry = {
      type: "text",
      text: textParam
    };
    if (isNamed) {
      const paramKey =
        typeof headerConfig.paramKey === "string"
          ? headerConfig.paramKey.trim()
          : "";
      if (!paramKey) {
        throw new WhatsAppApiError(
          "headerConfig.paramKey is required for NAMED text headers",
          { statusCode: 400 }
        );
      }
      paramEntry.parameter_name = paramKey;
    }

    return {
      type: "header",
      parameters: [paramEntry]
    };
  }

  if (MEDIA_HEADER_FORMATS.has(format)) {
    const validatedLink = validateMediaHttpsUrl(headerConfig.mediaLink);
    const mediaType = format.toLowerCase();
    const mediaObj = { link: validatedLink };

    if (
      mediaType === "document" &&
      typeof headerConfig.filename === "string" &&
      headerConfig.filename.trim()
    ) {
      mediaObj.filename = headerConfig.filename.trim();
    }

    return {
      type: "header",
      parameters: [
        {
          type: mediaType,
          [mediaType]: mediaObj
        }
      ]
    };
  }

  throw new WhatsAppApiError(`Unsupported header format: ${format}`, {
    statusCode: 400
  });
}

function buildBodyComponent(params, isNamed, paramNames) {
  const safeParams = Array.isArray(params) ? params : [];
  if (safeParams.length === 0) {
    return null;
  }

  const safeParamNames = Array.isArray(paramNames) ? paramNames : [];

  return {
    type: "body",
    parameters: safeParams.map((param, idx) => {
      const text =
        param === undefined || param === null ? "" : String(param);
      const entry = {
        type: "text",
        text
      };

      if (isNamed) {
        const paramName =
          typeof safeParamNames[idx] === "string"
            ? safeParamNames[idx].trim()
            : "";
        if (!paramName) {
          throw new WhatsAppApiError(
            `paramNames[${idx}] is required for NAMED template parameters`,
            { statusCode: 400 }
          );
        }
        entry.parameter_name = paramName;
      }

      return entry;
    })
  };
}

function buildButtonComponents(buttonConfig) {
  if (!Array.isArray(buttonConfig) || buttonConfig.length === 0) {
    return [];
  }

  const components = [];
  for (const btn of buttonConfig) {
    if (!btn) continue;

    const subType = String(btn.subType || "url").trim().toLowerCase();
    if (subType !== "url") {
      throw new WhatsAppApiError(`Unsupported button subType: ${subType}`, {
        statusCode: 400
      });
    }

    const index = Number(btn.index);
    if (!Number.isInteger(index) || index < 0 || index > 9) {
      throw new WhatsAppApiError("Button index must be an integer between 0 and 9", {
        statusCode: 400
      });
    }

    const text =
      btn.text === undefined || btn.text === null ? "" : String(btn.text).trim();
    if (!text) continue;

    components.push({
      type: "button",
      sub_type: "url",
      index: String(index),
      parameters: [
        {
          type: "text",
          text
        }
      ]
    });
  }

  return components;
}

async function sendCampaignMessage({
  phoneNumber,
  templateName,
  languageCode,
  params,
  parameterFormat = "POSITIONAL",
  paramNames = [],
  headerConfig = null,
  buttonConfig = null,
  defaultCountryCode
}) {
  const isNamed =
    String(parameterFormat || "POSITIONAL").toUpperCase() === "NAMED";

  const components = [];
  const headerComponent = buildHeaderComponent(headerConfig, isNamed);
  if (headerComponent) {
    components.push(headerComponent);
  }

  const bodyComponent = buildBodyComponent(params, isNamed, paramNames);
  if (bodyComponent) {
    components.push(bodyComponent);
  }

  components.push(...buildButtonComponents(buttonConfig));

  return sendWhatsAppMessage({
    to: phoneNumber,
    type: "template",
    templateName,
    languageCode,
    defaultCountryCode,
    components: components.length > 0 ? components : undefined
  });
}

module.exports = {
  sendCampaignMessage,
  sendWhatsAppMessage,
  validateMediaHttpsUrl,
  WhatsAppApiError
};
