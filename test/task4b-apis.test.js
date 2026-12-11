const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gossip-t4b-"));
process.env.DATA_DIR = tmpDir;
process.env.CAMPAIGN_SHEET_WEBHOOK_URL = "";

const db = require("../src/config/db");
const { initDatabase, run } = require("../src/services/dbService");
const { configureQueueDeps, drainQueue } = require("../src/services/queueService");
const { flushCampaignSheetQueue } = require("../src/services/campaignSheetService");
const { updateTrackedMessageStatus } = require("../src/services/messageTrackingService");
const settingsRouter = require("../src/routes/settings");
const audiencesRouter = require("../src/routes/audiences");
const campaignController = require("../src/controllers/campaignController");
const sendTestController = require("../src/controllers/sendTestController");

let originalFetch;

function createMockRes() {
  let resolveDone;
  const done = new Promise((resolve) => {
    resolveDone = resolve;
  });
  const headers = {};
  let statusCode = 200;

  const res = {
    setHeader(key, value) {
      headers[String(key).toLowerCase()] = value;
    },
    status(code) {
      statusCode = code;
      return this;
    },
    json(payload) {
      resolveDone({ statusCode, headers, body: payload });
      return this;
    },
    send(payload) {
      resolveDone({ statusCode, headers, body: payload });
      return this;
    }
  };

  return { res, done };
}

function invokeRouter(router, method, urlPath, { body = {}, file = null } = {}) {
  const { res, done } = createMockRes();
  const req = {
    method: method.toUpperCase(),
    url: urlPath,
    path: urlPath,
    headers: {},
    body,
    file
  };
  router.handle(req, res, () => {
    res.status(404).json({ error: "Not found" });
  });
  return done;
}

async function invokeHandler(handler, { body = {}, params = {}, file = null } = {}) {
  const { res, done } = createMockRes();
  const req = { body, params, file, headers: {} };
  await handler(req, res);
  return done;
}

test.before(() => {
  initDatabase();
});

test.beforeEach(async () => {
  originalFetch = global.fetch;
  process.env.CAMPAIGN_SHEET_WEBHOOK_URL = "";
  process.env.WHATSAPP_ACCESS_TOKEN = "test-token";
  process.env.PHONE_NUMBER_ID = "123456789";
  await drainQueue();
  await flushCampaignSheetQueue();
  configureQueueDeps({
    sendFn: async () => ({ data: { messages: [{ id: "wamid.default" }] } }),
    logFn: async () => {},
    sleepFn: async () => {}
  });
  run("DELETE FROM message_status_events");
  run("DELETE FROM messages");
  run("DELETE FROM campaign_recipients");
  run("DELETE FROM campaigns");
  run("DELETE FROM audience_contacts");
  run("DELETE FROM audiences");
  run("DELETE FROM workspace_settings");
});

test.afterEach(async () => {
  await drainQueue();
  await flushCampaignSheetQueue();
  global.fetch = originalFetch;
});

test.after(() => {
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("settings router GET and PUT validate bounds and persist values", async () => {
  const initial = await invokeRouter(settingsRouter, "GET", "/");
  assert.equal(initial.statusCode, 200);
  assert.equal(initial.body.success, true);
  assert.equal(typeof initial.body.data.messageDelayMs, "number");

  const updated = await invokeRouter(settingsRouter, "PUT", "/", {
    body: {
      defaultTestPhone: "9876543210",
      defaultCountryCode: "+44",
      messageDelayMs: 2500
    }
  });
  assert.equal(updated.statusCode, 200);
  assert.equal(updated.body.data.defaultTestPhone, "449876543210");
  assert.equal(updated.body.data.defaultCountryCode, "44");
  assert.equal(updated.body.data.messageDelayMs, 2500);

  const invalidDelay = await invokeRouter(settingsRouter, "PUT", "/", {
    body: { messageDelayMs: 100 }
  });
  assert.equal(invalidDelay.statusCode, 400);
  assert.equal(invalidDelay.body.success, false);
});

test("audiences router supports JSON create, CSV create, list, detail, and delete", async () => {
  const jsonCreated = await invokeRouter(audiencesRouter, "POST", "/", {
    body: {
      name: "VIP Leads",
      contacts: [
        { phone: "919888888881", params: ["Asha"] },
        { phone: "919888888882", params: ["Rohan"] }
      ]
    }
  });
  assert.equal(jsonCreated.statusCode, 201);
  assert.equal(jsonCreated.body.data.name, "VIP Leads");
  assert.equal(jsonCreated.body.data.totalContacts, 2);

  // Also simulate parsed CSV buffer route directly (since req.file bypasses multer middleware)
  const csvCreated = await invokeRouter(audiencesRouter, "POST", "/", {
    body: { name: "CSV Leads" },
    file: {
      buffer: Buffer.from("phone,name\n9811111111,Kabir\n9822222222,Meera\n", "utf8")
    }
  });
  assert.equal(csvCreated.statusCode, 201);
  assert.equal(csvCreated.body.data.totalContacts, 2);

  const listed = await invokeRouter(audiencesRouter, "GET", "/");
  assert.equal(listed.statusCode, 200);
  assert.equal(listed.body.data.length, 2);

  const detail = await invokeRouter(audiencesRouter, "GET", `/${csvCreated.body.data.id}`);
  assert.equal(detail.statusCode, 200);
  assert.equal(detail.body.data.contacts[0].phone, "919811111111");
  assert.deepEqual(detail.body.data.contacts[0].params, ["Kabir"]);

  const removed = await invokeRouter(audiencesRouter, "DELETE", `/${jsonCreated.body.data.id}`);
  assert.equal(removed.statusCode, 200);

  const missing = await invokeRouter(audiencesRouter, "GET", `/${jsonCreated.body.data.id}`);
  assert.equal(missing.statusCode, 404);

  const invalidContact = await invokeRouter(audiencesRouter, "POST", "/", {
    body: { name: "Bad Contact", contacts: [{ phone: "123", params: [] }] }
  });
  assert.equal(invalidContact.statusCode, 400);
});

test("previewCampaignCsv returns invalidRows and launch supports saveAudienceName + audienceId + SSRF validation", async () => {
  const previewRes = await invokeHandler(campaignController.previewCampaignCsv, {
    file: {
      buffer: Buffer.from("phone,name\n9876543210,Asha\n123,BadPhone\n", "utf8")
    },
    body: {
      parameterFormat: "NAMED",
      paramNames: JSON.stringify(["name"]),
      expectedParamCount: "1"
    }
  });
  assert.equal(previewRes.statusCode, 200);
  assert.equal(previewRes.body.data.validCount, 1);
  assert.equal(previewRes.body.data.invalidCount, 1);
  assert.equal(previewRes.body.data.invalidRows.length, 1);
  assert.equal(previewRes.body.data.invalidRows[0].phone, "123");

  // Reject malformed JSON fields and missing CSV columns before mutating state
  const malformedRes = await invokeHandler(campaignController.createCampaignFromUpload, {
    file: { buffer: Buffer.from("phone,name\n9876543210,Asha\n", "utf8") },
    body: { templateName: "promo_tpl", headerConfig: "{bad-json" }
  });
  assert.equal(malformedRes.statusCode, 400);

  const missingColRes = await invokeHandler(campaignController.createCampaignFromUpload, {
    file: { buffer: Buffer.from("phone,other\n9876543210,Asha\n", "utf8") },
    body: {
      templateName: "promo_tpl",
      parameterFormat: "NAMED",
      paramNames: JSON.stringify(["name"]),
      expectedParamCount: "1"
    }
  });
  assert.equal(missingColRes.statusCode, 400);

  // Empty expectedParamCount still extracts param1..paramN; 0-param headerless extracts 0 params
  const emptyExpPreview = await invokeHandler(campaignController.previewCampaignCsv, {
    file: { buffer: Buffer.from("phone,param1\n9876543210,VIP\n", "utf8") },
    body: { expectedParamCount: "" }
  });
  assert.equal(emptyExpPreview.statusCode, 200);
  assert.deepEqual(emptyExpPreview.body.data.firstRow.params, ["VIP"]);

  const zeroParamHeaderless = await invokeHandler(campaignController.previewCampaignCsv, {
    file: { buffer: Buffer.from("9876543210,ignored\n", "utf8") },
    body: { expectedParamCount: "0" }
  });
  assert.equal(zeroParamHeaderless.statusCode, 200);
  assert.deepEqual(zeroParamHeaderless.body.data.firstRow.params, []);

  // Reject private SSRF mediaLink (using memory buffer!)
  const csvBuffer = Buffer.from("phone,name\n9876543210,Asha\n9876543211,Rohan\n", "utf8");

  const ssrfRes = await invokeHandler(campaignController.createCampaignFromUpload, {
    file: { buffer: csvBuffer },
    body: {
      templateName: "promo_tpl",
      headerConfig: JSON.stringify({
        format: "IMAGE",
        mediaLink: "https://127.0.0.1/secret.png"
      })
    }
  });
  assert.equal(ssrfRes.statusCode, 400);

  // Past scheduledAt rejected
  const pastScheduledRes = await invokeHandler(campaignController.createCampaignFromUpload, {
    file: { buffer: csvBuffer },
    body: {
      templateName: "promo_tpl",
      scheduledAt: new Date(Date.now() - 60_000).toISOString()
    }
  });
  assert.equal(pastScheduledRes.statusCode, 400);

  // Launch with CSV buffer + saveAudienceName
  const sentPhones = [];
  configureQueueDeps({
    sendFn: async ({ phoneNumber }) => {
      sentPhones.push(phoneNumber);
      return { data: { messages: [{ id: `wamid.${phoneNumber}` }] } };
    },
    logFn: async () => {},
    sleepFn: async () => {}
  });

  const launchRes = await invokeHandler(campaignController.createCampaignFromUpload, {
    file: { buffer: csvBuffer },
    body: {
      templateName: "promo_tpl",
      languageCode: "en_US",
      parameterFormat: "NAMED",
      paramNames: JSON.stringify(["name"]),
      headerConfig: JSON.stringify({
        format: "IMAGE",
        mediaLink: "https://cdn.example.com/banner.jpg"
      }),
      saveAudienceName: "Saved Launch Audience"
    }
  });
  assert.equal(launchRes.statusCode, 202);
  assert.equal(launchRes.body.status, "started");
  await drainQueue();
  assert.deepEqual(sentPhones, ["919876543210", "919876543211"]);

  // Launch a future scheduled campaign using the saved audienceId, then cancel it
  const audiencesList = await invokeRouter(audiencesRouter, "GET", "/");
  assert.equal(audiencesList.body.data.length, 1);
  const savedAudienceId = audiencesList.body.data[0].id;

  const futureIso = new Date(Date.now() + 86_400_000).toISOString();
  const scheduledRes = await invokeHandler(campaignController.createCampaignFromUpload, {
    body: {
      templateName: "promo_tpl",
      audienceId: savedAudienceId,
      scheduledAt: futureIso
    }
  });
  assert.equal(scheduledRes.statusCode, 202);
  assert.equal(scheduledRes.body.status, "scheduled");

  const cancelScheduled = await invokeHandler(campaignController.cancelCampaignHandler, {
    params: { id: scheduledRes.body.campaignId }
  });
  assert.equal(cancelScheduled.statusCode, 200);
  assert.equal(cancelScheduled.body.data.status, "cancelled");

  const cancelAgain = await invokeHandler(campaignController.cancelCampaignHandler, {
    params: { id: scheduledRes.body.campaignId }
  });
  assert.equal(cancelAgain.statusCode, 409);
});

test("campaign pause, resume, retry-failed (excluding invalid), export formula escaping, and delete tombstone", async () => {
  let releaseFirst;
  const firstGate = new Promise((r) => {
    releaseFirst = r;
  });
  let callCount = 0;

  configureQueueDeps({
    sendFn: async ({ phoneNumber }) => {
      callCount += 1;
      if (callCount === 1) {
        await firstGate;
        return { data: { messages: [{ id: "wamid.1" }] } };
      }
      if (phoneNumber === "919800000002") {
        throw new Error("Transient failure");
      }
      return { data: { messages: [{ id: `wamid.${phoneNumber}` }] } };
    },
    logFn: async () => {},
    sleepFn: async () => {}
  });

  const csvPath = path.join(tmpDir, "lifecycle.csv");
  // Include formula-like param value to test CSV formula escaping and invalid row
  fs.writeFileSync(
    csvPath,
    "phone,name\n9800000001,=CMD()\n9800000002,Bob\n9800000003,Carol\n123,InvalidRow\n"
  );

  const launchRes = await invokeHandler(campaignController.createCampaignFromUpload, {
    file: { path: csvPath },
    body: {
      templateName: "lifecycle_tpl",
      parameterFormat: "NAMED",
      expectedParamCount: "1",
      paramNames: JSON.stringify(["name"])
    }
  });
  const campaignId = launchRes.body.campaignId;

  // Pause while first item is in-flight
  const pauseRes = await invokeHandler(campaignController.pauseCampaignHandler, {
    params: { id: campaignId }
  });
  assert.equal(pauseRes.statusCode, 200);
  assert.equal(pauseRes.body.data.status, "paused");

  releaseFirst();
  await drainQueue();

  // Resume rejects SSRF override before mutating status
  const badResume = await invokeHandler(campaignController.resumeCampaignHandler, {
    params: { id: campaignId },
    body: {
      headerConfig: { format: "IMAGE", mediaLink: "https://127.0.0.1/ssrf.jpg" }
    }
  });
  assert.equal(badResume.statusCode, 400);
  const stillPaused = await invokeHandler(campaignController.getCampaignStatus, {
    params: { id: campaignId }
  });
  assert.equal(stillPaused.body.data.status, "paused");

  // Resume remaining queued rows (2 and 3; 2 will fail)
  const resumeRes = await invokeHandler(campaignController.resumeCampaignHandler, {
    params: { id: campaignId }
  });
  assert.equal(resumeRes.statusCode, 200);
  assert.equal(resumeRes.body.resumedCount, 2);
  await drainQueue();

  // Mark sent messages delivered via webhook tracking so campaign transitions to completed
  await updateTrackedMessageStatus({
    messageId: "wamid.1",
    recipientId: "919800000001",
    status: "delivered"
  });
  await updateTrackedMessageStatus({
    messageId: "wamid.919800000003",
    recipientId: "919800000003",
    status: "delivered"
  });

  const statusAfterResume = await invokeHandler(campaignController.getCampaignStatus, {
    params: { id: campaignId }
  });
  assert.equal(statusAfterResume.body.data.status, "completed");
  assert.equal(statusAfterResume.body.data.sent, 2);
  assert.equal(statusAfterResume.body.data.delivered, 2);
  assert.equal(statusAfterResume.body.data.failed, 2); // 1 runtime fail + 1 invalid CSV row

  // Retry failed: only 919800000002 should be retried (not invalid "123")
  const retriedPhones = [];
  configureQueueDeps({
    sendFn: async ({ phoneNumber }) => {
      retriedPhones.push(phoneNumber);
      return { data: { messages: [{ id: "wamid.retried" }] } };
    },
    logFn: async () => {},
    sleepFn: async () => {}
  });

  const retryRes = await invokeHandler(campaignController.retryFailedCampaignHandler, {
    params: { id: campaignId }
  });
  assert.equal(retryRes.statusCode, 200);
  assert.equal(retryRes.body.retriedCount, 1);
  await drainQueue();
  assert.deepEqual(retriedPhones, ["919800000002"]);

  // Export CSV: check BOM and formula escaping
  const exportRes = await invokeHandler(campaignController.exportCampaignReportHandler, {
    params: { id: campaignId }
  });
  assert.equal(exportRes.statusCode, 200);
  assert.equal(exportRes.headers["content-type"], "text/csv; charset=utf-8");
  assert.ok(exportRes.body.startsWith("\uFEFF"));
  assert.ok(exportRes.body.includes(`"'=CMD()"`));

  // Active processing campaign refuses delete (409) until completed or paused/cancelled
  const blockedDelete = await invokeHandler(campaignController.deleteCampaignHandler, {
    params: { id: campaignId }
  });
  assert.equal(blockedDelete.statusCode, 409);

  // Deliver the retried message so campaign becomes completed (only invalid row left!)
  await updateTrackedMessageStatus({
    messageId: "wamid.retried",
    recipientId: "919800000002",
    status: "delivered"
  });

  // Retrying failed when only 'invalid' row exists returns 400 and leaves status completed
  const noRetryRes = await invokeHandler(campaignController.retryFailedCampaignHandler, {
    params: { id: campaignId }
  });
  assert.equal(noRetryRes.statusCode, 400);
  const afterNoRetry = await invokeHandler(campaignController.getCampaignStatus, {
    params: { id: campaignId }
  });
  assert.equal(afterNoRetry.body.data.status, "completed");

  // Delete fails with 502 and preserves local campaign if Sheet tombstone sync fails
  process.env.CAMPAIGN_SHEET_WEBHOOK_URL = "https://script.google.com/macros/s/test/exec";
  global.fetch = async () => ({
    ok: false,
    status: 500,
    text: async () => "sheet down"
  });
  const failedDeleteRes = await invokeHandler(campaignController.deleteCampaignHandler, {
    params: { id: campaignId }
  });
  assert.equal(failedDeleteRes.statusCode, 502);
  const stillExists = await invokeHandler(campaignController.getCampaignStatus, {
    params: { id: campaignId }
  });
  assert.equal(stillExists.statusCode, 200);

  // Delete succeeds and posts tombstone batch when Sheet sync succeeds
  const postedBatches = [];
  global.fetch = async (url, init) => {
    postedBatches.push(JSON.parse(init.body));
    return { ok: true, status: 200, text: async () => "{}" };
  };

  const deleteRes = await invokeHandler(campaignController.deleteCampaignHandler, {
    params: { id: campaignId }
  });
  assert.equal(deleteRes.statusCode, 200);
  assert.equal(postedBatches.length, 1);
  assert.equal(postedBatches[0].action, "upsert_batch");
  assert.equal(postedBatches[0].rows[0].status, "deleted");
});

test("sendTestMessage sends composite header, named params, button config, and default country code", async () => {
  await invokeRouter(settingsRouter, "PUT", "/", {
    body: { defaultCountryCode: "91" }
  });

  let capturedPayload = null;
  global.fetch = async (url, init) => {
    capturedPayload = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ messages: [{ id: "wamid.test1" }] })
    };
  };

  const res = await invokeHandler(sendTestController.sendTestMessage, {
    body: {
      type: "template",
      to: "9876500000",
      templateName: "order_alert",
      languageCode: "en_US",
      parameterFormat: "NAMED",
      paramNames: ["customer"],
      params: ["Shubham"],
      headerConfig: { format: "IMAGE", mediaLink: "https://cdn.example.com/order.png" },
      buttonConfig: [{ index: 0, subType: "url", text: "ORD-99" }]
    }
  });

  assert.equal(res.statusCode, 200);
  assert.equal(capturedPayload.to, "919876500000");
  assert.equal(capturedPayload.template.components.length, 3);
  assert.equal(capturedPayload.template.components[0].type, "header");
  assert.equal(capturedPayload.template.components[1].parameters[0].parameter_name, "customer");
  assert.equal(capturedPayload.template.components[2].type, "button");
});
