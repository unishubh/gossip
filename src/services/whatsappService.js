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

/**
 * Fetches all APPROVED WhatsApp message templates for the configured WABA,
 * following Meta Graph API cursor pagination when present.
 */
async function fetchApprovedTemplates() {
  const { accessToken, wabaId } = getWabaConfig();
  const baseUrl = `https://graph.facebook.com/${WHATSAPP_TEMPLATES_API_VERSION}/${wabaId}/message_templates?status=APPROVED`;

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
        templates.push({
          id: tpl.id || `${tpl.name}:${tpl.language || "en_US"}`,
          name: tpl.name,
          language: tpl.language || "en_US",
          category: tpl.category || null,
          status: tpl.status || "APPROVED",
          components: Array.isArray(tpl.components) ? tpl.components : []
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
  WhatsAppApiError
};
