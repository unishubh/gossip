const test = require("node:test");
const assert = require("node:assert/strict");

const {
  parseTemplateSchema,
  fetchApprovedTemplates
} = require("../src/services/whatsappService");
const {
  sendCampaignMessage,
  validateMediaHttpsUrl,
  WhatsAppApiError
} = require("../src/services/messageService");

let originalFetch;
let originalEnv;

test.beforeEach(() => {
  originalFetch = global.fetch;
  originalEnv = {
    WHATSAPP_ACCESS_TOKEN: process.env.WHATSAPP_ACCESS_TOKEN,
    PHONE_NUMBER_ID: process.env.PHONE_NUMBER_ID,
    WABA_ID: process.env.WABA_ID
  };
  process.env.WHATSAPP_ACCESS_TOKEN = "token";
  process.env.PHONE_NUMBER_ID = "12345";
  process.env.WABA_ID = "99999";
});

test.afterEach(() => {
  global.fetch = originalFetch;
  for (const [k, v] of Object.entries(originalEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

test("parseTemplateSchema parses NAMED, POSITIONAL headers, media headers, and unsupported features", () => {
  const richNamed = parseTemplateSchema({
    parameter_format: "NAMED",
    components: [
      {
        type: "HEADER",
        format: "TEXT",
        text: "Welcome {{first_name}}",
        example: {
          header_text_named_params: [{ param_name: "first_name", example: "Aarav" }]
        }
      },
      {
        type: "BODY",
        text: "Order {{order_id}} is confirmed.",
        example: {
          body_text_named_params: [{ param_name: "order_id", example: "#901" }]
        }
      },
      {
        type: "BUTTONS",
        buttons: [
          { type: "URL", text: "Visit Site", url: "https://example.com" },
          { type: "URL", text: "Track Order", url: "https://example.com/track/{{1}}", example: ["901"] }
        ]
      }
    ]
  });

  assert.equal(richNamed.unsupportedFeatures.length, 0);
  assert.deepEqual(richNamed.header.params, [
    { key: "first_name", index: 0, example: "Aarav" }
  ]);
  assert.equal(richNamed.buttons[0].hasDynamicParam, false);
  assert.equal(richNamed.buttons[1].hasDynamicParam, true);
  assert.equal(richNamed.buttons[1].index, 1);

  const posText = parseTemplateSchema({
    parameter_format: "POSITIONAL",
    components: [
      { type: "HEADER", format: "TEXT", text: "Hi {{1}}", example: { header_text: ["Aarav"] } },
      { type: "BODY", text: "Code {{1}}", example: { body_text: [["555"]] } }
    ]
  });
  assert.deepEqual(posText.header.params, [{ key: "1", index: 0, example: "Aarav" }]);

  for (const format of ["IMAGE", "VIDEO", "DOCUMENT"]) {
    const media = parseTemplateSchema({
      components: [
        { type: "HEADER", format },
        { type: "BODY", text: "Static body" }
      ]
    });
    assert.equal(media.unsupportedFeatures.length, 0);
    assert.equal(media.header.format, format);
  }

  const unsupported = parseTemplateSchema({
    components: [
      { type: "HEADER", format: "LOCATION" },
      { type: "CAROUSEL" },
      { type: "LIMITED_TIME_OFFER" },
      {
        type: "BUTTONS",
        buttons: [
          { type: "COPY_CODE", text: "Copy" },
          { type: "FLOW", text: "Open" }
        ]
      }
    ]
  });
  assert.deepEqual(unsupported.unsupportedFeatures, [
    "LOCATION media header",
    "CAROUSEL",
    "LIMITED_TIME_OFFER",
    "COPY_CODE button",
    "FLOW button"
  ]);
});

test("validateMediaHttpsUrl blocks SSRF vectors including IPv6-mapped IPv4, trailing dots, and credentials", () => {
  assert.equal(
    validateMediaHttpsUrl("https://cdn.example.com/flyer.pdf"),
    "https://cdn.example.com/flyer.pdf"
  );

  for (const bad of [
    "",
    "   ",
    null,
    undefined,
    "not-a-url",
    "http://example.com/img.png",
    "https://localhost/img.png",
    "https://localhost./img.png",
    "https://metadata.google.internal./",
    "https://metadata/latest",
    "https://user:pass@cdn.example.com/img.png",
    "https://127.0.0.1/img.png",
    "https://169.254.169.254/latest/meta-data",
    "https://10.0.0.5/img.png",
    "https://192.168.1.10/img.png",
    "https://172.16.0.1/img.png",
    "https://224.0.0.1/img.png",
    "https://[::1]/img.png",
    "https://[::ffff:127.0.0.1]/img.png",
    "https://[::ffff:169.254.169.254]/latest/meta-data",
    "https://[fe81::1]/img.png",
    "https://[fc00::1]/img.png"
  ]) {
    assert.throws(() => validateMediaHttpsUrl(bad), WhatsAppApiError);
  }
});

test("sendCampaignMessage builds DOCUMENT header, NAMED body, and dynamic button index 1", async () => {
  const sent = [];
  global.fetch = async (url, opts) => {
    sent.push(JSON.parse(opts.body));
    return { ok: true, status: 200, json: async () => ({ messages: [{ id: "wamid.1" }] }) };
  };

  await sendCampaignMessage({
    phoneNumber: "9580174041",
    defaultCountryCode: "91",
    templateName: "order_doc",
    languageCode: "en_US",
    parameterFormat: "NAMED",
    paramNames: ["order_id"],
    params: ["#901"],
    headerConfig: {
      format: "DOCUMENT",
      mediaLink: "https://cdn.example.com/invoice.pdf",
      filename: "invoice.pdf"
    },
    buttonConfig: [{ index: 1, subType: "url", text: "901" }]
  });

  assert.equal(sent[0].to, "919580174041");
  assert.deepEqual(sent[0].template.components, [
    {
      type: "header",
      parameters: [
        {
          type: "document",
          document: { link: "https://cdn.example.com/invoice.pdf", filename: "invoice.pdf" }
        }
      ]
    },
    {
      type: "body",
      parameters: [{ type: "text", parameter_name: "order_id", text: "#901" }]
    },
    {
      type: "button",
      sub_type: "url",
      index: "1",
      parameters: [{ type: "text", text: "901" }]
    }
  ]);
});

test("sendCampaignMessage supports IMAGE/VIDEO headers without filename, POSITIONAL TEXT header, and 0-param templates", async () => {
  const sent = [];
  global.fetch = async (url, opts) => {
    sent.push(JSON.parse(opts.body));
    return { ok: true, status: 200, json: async () => ({ messages: [{ id: "wamid.2" }] }) };
  };

  await sendCampaignMessage({
    phoneNumber: "919580174041",
    templateName: "img_tpl",
    languageCode: "en_US",
    params: [],
    headerConfig: { format: "IMAGE", mediaLink: "https://cdn.example.com/a.jpg", filename: "ignored.jpg" }
  });
  assert.deepEqual(sent[0].template.components, [
    { type: "header", parameters: [{ type: "image", image: { link: "https://cdn.example.com/a.jpg" } }] }
  ]);

  await sendCampaignMessage({
    phoneNumber: "919580174041",
    templateName: "vid_tpl",
    languageCode: "en_US",
    params: [],
    headerConfig: { format: "VIDEO", mediaLink: "https://cdn.example.com/v.mp4" }
  });
  assert.deepEqual(sent[1].template.components, [
    { type: "header", parameters: [{ type: "video", video: { link: "https://cdn.example.com/v.mp4" } }] }
  ]);

  await sendCampaignMessage({
    phoneNumber: "919580174041",
    templateName: "pos_header",
    languageCode: "en_US",
    parameterFormat: "POSITIONAL",
    params: [],
    headerConfig: { format: "TEXT", paramKey: "1", textParam: "Shubham" }
  });
  assert.deepEqual(sent[2].template.components, [
    { type: "header", parameters: [{ type: "text", text: "Shubham" }] }
  ]);

  await sendCampaignMessage({
    phoneNumber: "919580174041",
    templateName: "hello_world",
    languageCode: "en_US",
    params: [],
    headerConfig: { format: "TEXT", textParam: "   " }
  });
  assert.equal(sent[3].template.components, undefined);
});

test("sendCampaignMessage rejects invalid header, NAMED paramNames, and button configs before calling fetch", async () => {
  let fetchCalls = 0;
  global.fetch = async () => {
    fetchCalls += 1;
    return { ok: true, status: 200, json: async () => ({}) };
  };

  await assert.rejects(
    () =>
      sendCampaignMessage({
        phoneNumber: "919580174041",
        templateName: "bad_media",
        languageCode: "en_US",
        params: [],
        headerConfig: { format: "IMAGE", mediaLink: "" }
      }),
    WhatsAppApiError
  );

  await assert.rejects(
    () =>
      sendCampaignMessage({
        phoneNumber: "919580174041",
        templateName: "loc_tpl",
        languageCode: "en_US",
        params: [],
        headerConfig: { format: "LOCATION" }
      }),
    WhatsAppApiError
  );

  await assert.rejects(
    () =>
      sendCampaignMessage({
        phoneNumber: "919580174041",
        templateName: "named_bad",
        languageCode: "en_US",
        parameterFormat: "NAMED",
        paramNames: null,
        params: ["Shubham"]
      }),
    WhatsAppApiError
  );

  await assert.rejects(
    () =>
      sendCampaignMessage({
        phoneNumber: "919580174041",
        templateName: "btn_bad_idx",
        languageCode: "en_US",
        params: [],
        buttonConfig: [{ index: "abc", subType: "url", text: "123" }]
      }),
    WhatsAppApiError
  );

  await assert.rejects(
    () =>
      sendCampaignMessage({
        phoneNumber: "919580174041",
        templateName: "btn_bad_sub",
        languageCode: "en_US",
        params: [],
        buttonConfig: [{ index: 0, subType: "quick_reply", text: "Yes" }]
      }),
    WhatsAppApiError
  );

  assert.equal(fetchCalls, 0);
});

test("fetchApprovedTemplates ignores non-Meta paging.next origins", async () => {
  const calledUrls = [];
  global.fetch = async (url) => {
    calledUrls.push(url);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        data: [{ id: "1", name: "hello", language: "en_US", status: "APPROVED", components: [] }],
        paging: { next: "https://evil.example.com/steal-token" }
      })
    };
  };

  const result = await fetchApprovedTemplates();
  assert.equal(result.length, 1);
  assert.equal(calledUrls.length, 1);
});
