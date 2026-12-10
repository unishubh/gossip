const { normalizePhoneNumber } = require("../utils/phone");

const WHATSAPP_API_VERSION = "v21.0";
const WHATSAPP_TEMPLATES_API_VERSION = "v23.0";

class WhatsAppApiError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = "WhatsAppApiError";
    this.statusCode = options.statusCode || 500;
    this.details = options.details || null;
  }
}

function getWhatsAppConfig() {
  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneNumberId =
    process.env.PHONE_NUMBER_ID || process.env.WHATSAPP_PHONE_NUMBER_ID;

  if (!accessToken || !phoneNumberId) {
    throw new WhatsAppApiError("WhatsApp API credentials are not configured", {
      statusCode: 500,
      details: {
        missing: [
          !accessToken ? "WHATSAPP_ACCESS_TOKEN" : null,
          !phoneNumberId ? "PHONE_NUMBER_ID" : null
        ].filter(Boolean)
      }
    });
  }

  return {
    accessToken,
    phoneNumberId
  };
}

function getWabaConfig() {
  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN;
  const wabaId =
    process.env.WABA_ID || process.env.WHATSAPP_BUSINESS_ACCOUNT_ID;

  if (!accessToken || !wabaId) {
    throw new WhatsAppApiError(
      "WhatsApp Business Account credentials are not configured",
      {
        statusCode: 500,
        details: {
          missing: [
            !accessToken ? "WHATSAPP_ACCESS_TOKEN" : null,
            !wabaId ? "WABA_ID" : null
          ].filter(Boolean)
        }
      }
    );
  }

  return {
    accessToken,
    wabaId
  };
}

function buildTemplatePayload(payload) {
  const { to, templateName, languageCode, components } = payload;

  if (!templateName || !languageCode) {
    throw new WhatsAppApiError(
      "templateName and languageCode are required for template messages",
      {
        statusCode: 400,
        details: {
          payload
        }
      }
    );
  }

  const requestBody = {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    type: "template",
    template: {
      name: templateName,
      language: {
        code: languageCode
      }
    }
  };

  if (Array.isArray(components) && components.length > 0) {
    requestBody.template.components = components;
  }

  return requestBody;
}

function buildTextPayload(payload) {
  const { to, text } = payload;

  if (!text || typeof text.body !== "string" || !text.body.trim()) {
    throw new WhatsAppApiError("text.body is required for text messages", {
      statusCode: 400,
      details: {
        payload
      }
    });
  }

  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to,
    type: "text",
    text: {
      body: text.body
    }
  };
}

function buildRequestBody(payload) {
  if (!payload || typeof payload !== "object") {
    throw new WhatsAppApiError("Payload is required", {
      statusCode: 400
    });
  }

  if (!payload.to || typeof payload.to !== "string") {
    throw new WhatsAppApiError("to is required", {
      statusCode: 400,
      details: {
        payload
      }
    });
  }

  const normalizedTo = normalizePhoneNumber(payload.to);

  if (!normalizedTo) {
    throw new WhatsAppApiError("Invalid recipient phone number", {
      statusCode: 400,
      details: {
        payload
      }
    });
  }

  const normalizedPayload = {
    ...payload,
    to: normalizedTo
  };

  if (normalizedPayload.type === "template") {
    return buildTemplatePayload(normalizedPayload);
  }

  if (normalizedPayload.type === "text") {
    return buildTextPayload(normalizedPayload);
  }

  throw new WhatsAppApiError("Unsupported WhatsApp message type", {
    statusCode: 400,
    details: {
      supportedTypes: ["template", "text"],
      payload
    }
  });
}

async function parseApiResponse(response) {
  try {
    return await response.json();
  } catch (error) {
    return null;
  }
}

async function requestMetaGraphApi(url, fetchOptions) {
  let response;

  try {
    response = await fetch(url, fetchOptions);
  } catch (error) {
    console.error("WhatsApp API transport error:", error.stack || error);
    throw new WhatsAppApiError("Failed to reach WhatsApp API", {
      statusCode: 502,
      details: {
        cause: error.message
      }
    });
  }

  const data = await parseApiResponse(response);

  if (!response.ok) {
    const apiMessage =
      data && data.error && data.error.message
        ? data.error.message
        : "WhatsApp API request failed";

    console.error("WhatsApp API error:", {
      statusCode: response.status,
      message: apiMessage,
      details: data
    });

    throw new WhatsAppApiError(apiMessage, {
      statusCode: response.status,
      details: data
    });
  }

  return {
    statusCode: response.status,
    data
  };
}

async function sendWhatsAppMessage(payload) {
  const { accessToken, phoneNumberId } = getWhatsAppConfig();
  const url = `https://graph.facebook.com/${WHATSAPP_API_VERSION}/${phoneNumberId}/messages`;
  const requestBody = buildRequestBody(payload);

  console.log("WhatsApp API request:", requestBody);

  const { statusCode, data } = await requestMetaGraphApi(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(requestBody)
  });

  const result = {
    success: true,
    statusCode,
    data
  };

  console.log("WhatsApp API response:", result);

  return result;
}

function extractPlaceholders(text) {
  if (!text || typeof text !== "string") {
    return [];
  }

  const seen = new Set();
  const keys = [];
  const regex = /\{\{\s*([^}]+?)\s*\}\}/g;
  let match;

  while ((match = regex.exec(text)) !== null) {
    const key = match[1].trim();
    if (key && !seen.has(key)) {
      seen.add(key);
      keys.push(key);
    }
  }

  return keys;
}

function parseTemplateSchema(tpl) {
  const components = Array.isArray(tpl?.components) ? tpl.components : [];
  const parameterFormat = String(tpl?.parameter_format || "POSITIONAL").toUpperCase();
  const unsupportedFeatures = [];

  let header = null;
  let body = { text: "", params: [] };
  let footer = null;
  const buttons = [];

  for (const comp of components) {
    if (!comp || !comp.type) continue;
    const type = String(comp.type).toUpperCase();

    if (type === "HEADER") {
      const format = String(comp.format || "TEXT").toUpperCase();
      if (format === "TEXT") {
        const keys = extractPlaceholders(comp.text);
        const namedExamples = new Map(
          (comp.example?.header_text_named_params || []).map((item) => [
            item.param_name,
            item.example || ""
          ])
        );
        const positionalExamples = Array.isArray(comp.example?.header_text)
          ? comp.example.header_text
          : [];

        const params = keys.map((key, idx) => ({
          key,
          index: idx,
          example:
            parameterFormat === "NAMED"
              ? namedExamples.get(key) || ""
              : positionalExamples[idx] || ""
        }));

        if (params.length > 0) {
          unsupportedFeatures.push("Parameterized text header");
        }

        header = {
          format,
          text: comp.text || "",
          params
        };
      } else {
        unsupportedFeatures.push(`${format} media header`);
        header = {
          format,
          text: "",
          params: [],
          exampleHandle: comp.example?.header_handle?.[0] || null
        };
      }
    } else if (type === "BODY") {
      const rawKeys = extractPlaceholders(comp.text);
      const orderedKeys =
        parameterFormat === "POSITIONAL"
          ? [...rawKeys].sort((a, b) => Number(a) - Number(b))
          : rawKeys;

      const namedExamples = new Map(
        (comp.example?.body_text_named_params || []).map((item) => [
          item.param_name,
          item.example || ""
        ])
      );
      const positionalExamples = Array.isArray(comp.example?.body_text?.[0])
        ? comp.example.body_text[0]
        : [];

      const params = orderedKeys.map((key, idx) => ({
        key,
        index: idx,
        example:
          parameterFormat === "NAMED"
            ? namedExamples.get(key) || ""
            : positionalExamples[idx] || ""
      }));

      body = {
        text: comp.text || "",
        params
      };
    } else if (type === "FOOTER") {
      footer = {
        text: comp.text || ""
      };
    } else if (type === "BUTTONS" && Array.isArray(comp.buttons)) {
      comp.buttons.forEach((btn, idx) => {
        if (!btn) return;
        const btnType = String(btn.type || "").toUpperCase();
        const hasDynamicParam =
          btnType === "URL" && /\{\{\s*[^}]+\s*\}\}/.test(btn.url || "");

        if (hasDynamicParam) {
          unsupportedFeatures.push("Dynamic URL button");
        } else if (btnType === "COPY_CODE" || btnType === "FLOW") {
          unsupportedFeatures.push(`${btnType} button`);
        }

        buttons.push({
          index: idx,
          type: btnType,
          text: btn.text || "",
          url: btn.url || "",
          phoneNumber: btn.phone_number || "",
          hasDynamicParam,
          example: Array.isArray(btn.example) ? btn.example[0] || "" : ""
        });
      });
    } else if (type === "CAROUSEL" || type === "LIMITED_TIME_OFFER") {
      unsupportedFeatures.push(type);
    }
  }

  return {
    parameterFormat,
    header,
    body,
    footer,
    buttons,
    unsupportedFeatures: Array.from(new Set(unsupportedFeatures))
  };
}

/**
 * Fetches all APPROVED WhatsApp message templates for the configured WABA,
 * following Meta Graph API cursor pagination when present.
 */
async function fetchApprovedTemplates() {
  const { accessToken, wabaId } = getWabaConfig();
  const baseUrl = `https://graph.facebook.com/${WHATSAPP_TEMPLATES_API_VERSION}/${wabaId}/message_templates?status=APPROVED&fields=id,name,language,category,status,parameter_format,components`;

  const templates = [];
  let nextUrl = baseUrl;
  let pageCount = 0;
  const maxPages = 20;

  while (nextUrl && pageCount < maxPages) {
    pageCount += 1;

    const { data } = await requestMetaGraphApi(nextUrl, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`
      }
    });

    if (Array.isArray(data?.data)) {
      for (const tpl of data.data) {
        if (!tpl || !tpl.name) continue;
        if (tpl.status && tpl.status !== "APPROVED") continue;
        const components = Array.isArray(tpl.components) ? tpl.components : [];
        const schema = parseTemplateSchema({
          ...tpl,
          components
        });
        templates.push({
          id: tpl.id || `${tpl.name}:${tpl.language || "en_US"}`,
          name: tpl.name,
          language: tpl.language || "en_US",
          category: tpl.category || null,
          status: tpl.status || "APPROVED",
          parameterFormat: schema.parameterFormat,
          components,
          schema
        });
      }
    }

    nextUrl = data?.paging?.next || null;
  }

  return templates;
}

module.exports = {
  sendWhatsAppMessage,
  fetchApprovedTemplates,
  parseTemplateSchema,
  WhatsAppApiError
};
