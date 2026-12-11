const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

async function loadFrontendUtils() {
  const helpersUrl = pathToFileURL(
    path.resolve(__dirname, "../frontend/src/utils/templateHelpers.js")
  ).href;
  const formattersUrl = pathToFileURL(
    path.resolve(__dirname, "../frontend/src/utils/formatters.js")
  ).href;
  const [helpers, formatters] = await Promise.all([
    import(helpersUrl),
    import(formattersUrl)
  ]);
  return { ...helpers, ...formatters };
}

test("extractTemplateSchema parses Meta nested schema with IMAGE header, NAMED body params, and dynamic URL button", async () => {
  const { extractTemplateSchema, buildTemplateSampleCsv, validateHeaderConfigClient } =
    await loadFrontendUtils();

  const tpl = {
    name: "order_dispatch",
    language: "en_US",
    parameterFormat: "NAMED",
    schema: {
      header: {
        format: "IMAGE",
        text: "",
        params: [],
        exampleHandle: "https://cdn.example.com/example.png"
      },
      body: {
        text: "Hi {{customer_name}}, package {{tracking_id}} shipped!",
        params: [
          { key: "customer_name", index: 0, example: "Asha" },
          { key: "tracking_id", index: 1, example: "TRK-99" }
        ]
      },
      footer: { text: "Reply STOP to opt out" },
      buttons: [
        { index: 0, type: "QUICK_REPLY", text: "Help", hasDynamicParam: false },
        {
          index: 1,
          type: "URL",
          text: "Track Package",
          url: "https://track.example.com/{{1}}",
          hasDynamicParam: true,
          example: "https://track.example.com/TRK-99"
        }
      ],
      unsupportedFeatures: []
    }
  };

  const schema = extractTemplateSchema(tpl);
  assert.equal(schema.parameterFormat, "NAMED");
  assert.equal(schema.paramCount, 2);
  assert.deepEqual(schema.paramNames, ["customer_name", "tracking_id"]);
  assert.deepEqual(schema.exampleParams, ["Asha", "TRK-99"]);
  assert.equal(schema.header.format, "IMAGE");
  assert.equal(schema.bodyText, "Hi {{customer_name}}, package {{tracking_id}} shipped!");
  assert.equal(schema.footerText, "Reply STOP to opt out");
  assert.equal(schema.buttons.length, 2);
  assert.equal(schema.dynamicButtons.length, 1);
  assert.equal(schema.dynamicButtons[0].index, 1);

  const sampleCsv = buildTemplateSampleCsv(tpl);
  assert.ok(sampleCsv.startsWith("phone,customer_name,tracking_id\n"));
  assert.ok(sampleCsv.includes("Asha"));
  assert.ok(sampleCsv.includes("TRK-99"));

  assert.match(
    validateHeaderConfigClient(schema.header, { mediaLink: "http://example.com/img.png" }, "NAMED"),
    /https/i
  );
  assert.equal(
    validateHeaderConfigClient(schema.header, { mediaLink: "https://cdn.example.com/img.png" }, "NAMED"),
    null
  );
});

test("extractTemplateSchema supports NAMED TEXT header parameters and 0-param templates", async () => {
  const { extractTemplateSchema, validateHeaderConfigClient } =
    await loadFrontendUtils();

  const tpl = {
    name: "promo_alert",
    parameterFormat: "NAMED",
    schema: {
      header: {
        format: "TEXT",
        text: "Offer for {{city}}",
        params: [{ key: "city", index: 0, example: "Bengaluru" }]
      },
      body: { text: "Flash sale live today!", params: [] },
      buttons: [],
      unsupportedFeatures: []
    }
  };

  const schema = extractTemplateSchema(tpl);
  assert.equal(schema.paramCount, 0);
  assert.equal(schema.header.hasDynamicParam, true);
  assert.equal(schema.header.paramKey, "city");
  assert.equal(schema.header.example, "Bengaluru");

  assert.match(
    validateHeaderConfigClient(schema.header, { text: "" }, "NAMED"),
    /header text parameter/i
  );
  assert.equal(
    validateHeaderConfigClient(schema.header, { text: "Mumbai" }, "NAMED"),
    null
  );
});

test("formatters normalize 10-digit and leading-0 11-digit phones and compute delivery rates safely", async () => {
  const { normalizePhonePreview, formatDeliveryRate, truncateId } =
    await loadFrontendUtils();

  assert.equal(normalizePhonePreview("9876543210", "91"), "919876543210");
  assert.equal(normalizePhonePreview("09876543210", "91"), "919876543210");
  assert.equal(normalizePhonePreview("+44 7911 123456", "91"), "447911123456");

  assert.equal(formatDeliveryRate(0, 0), "—");
  assert.equal(formatDeliveryRate(8, 2), "80%");
  assert.equal(truncateId("1234567890", 8), "12345678…");
});
