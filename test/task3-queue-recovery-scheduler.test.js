const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gossip-t3-"));
process.env.DATA_DIR = tmpDir;
process.env.CAMPAIGN_SHEET_WEBHOOK_URL = "";

const db = require("../src/config/db");
const { initDatabase, run, all } = require("../src/services/dbService");
const {
  createCampaign,
  getCampaignById,
  recoverInterruptedCampaigns,
  deleteCampaignById
} = require("../src/services/campaignService");
const {
  createCampaignRecipientRecords,
  requeueFailedRecipients,
  getCampaignRecords
} = require("../src/services/campaignRecordService");
const {
  hydrateRowsIntoSqlite,
  tombstoneRowsInSheet,
  flushCampaignSheetQueue
} = require("../src/services/campaignSheetService");
const {
  enqueueCampaignMessages,
  pauseCampaignQueue,
  cancelCampaignQueue,
  drainQueue,
  configureQueueDeps,
  _getQueueLength,
  _getInFlightCount
} = require("../src/services/queueService");
const {
  updateTrackedMessageStatus,
  getTrackedMessageById
} = require("../src/services/messageTrackingService");
const { runSchedulerTick } = require("../src/services/schedulerService");

let originalFetch;

test.before(() => {
  initDatabase();
});

test.beforeEach(() => {
  originalFetch = global.fetch;
  process.env.CAMPAIGN_SHEET_WEBHOOK_URL = "";
  configureQueueDeps({ logFn: async () => {} });
  run("DELETE FROM message_status_events");
  run("DELETE FROM messages");
  run("DELETE FROM campaign_recipients");
  run("DELETE FROM campaigns");
});

test.afterEach(() => {
  configureQueueDeps();
  global.fetch = originalFetch;
});

test.after(() => {
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("hydrateRowsIntoSqlite skips deleted tombstones, avoids FK errors on messages, and preserves statuses", async () => {
  const c1 = await createCampaign({ templateName: "t1", total: 1, queued: 1, status: "processing" });
  run("INSERT INTO messages (id, campaign_id, phone, status) VALUES ('wamid.existing', ?, '919580174041', 'sent')", [c1.id]);
  run("INSERT INTO message_status_events (message_id, status, recipient_id, raw_payload) VALUES ('wamid.existing', 'sent', '919580174041', '{}')");

  const pausedCamp = await createCampaign({ templateName: "t_paused", total: 1, queued: 1, status: "paused" });
  run(
    "INSERT INTO campaign_recipients (id, campaign_id, phone, status, updated_at) VALUES ('rec-p1', ?, '919999999999', 'sent', '2026-12-10T10:00:00.000Z')",
    [pausedCamp.id]
  );

  const res = hydrateRowsIntoSqlite([
    {
      recordId: "rec-live-1",
      campaignId: c1.id,
      templateName: "t1",
      phone: "919580174041",
      status: "delivered",
      messageId: "wamid.existing",
      updatedAt: "2026-12-10T11:00:00.000Z"
    },
    {
      recordId: "rec-del-1",
      campaignId: "deleted-camp-1",
      templateName: "gone",
      phone: "919000000000",
      status: "deleted"
    },
    {
      recordId: "rec-interrupted-1",
      campaignId: "camp-int-1",
      templateName: "t2",
      phone: "919876543210",
      status: "queued"
    },
    {
      recordId: "rec-cancel-1",
      campaignId: "camp-can-1",
      templateName: "t3",
      phone: "919111111111",
      status: "cancelled"
    },
    {
      recordId: "rec-p1",
      campaignId: pausedCamp.id,
      templateName: "t_paused",
      phone: "919999999999",
      status: "queued",
      updatedAt: "2026-12-09T10:00:00.000Z" // Older than SQLite row -> must NOT overwrite!
    }
  ]);

  assert.equal(res.campaignsRestored, 4);
  assert.equal(await getCampaignById("deleted-camp-1"), null);
  assert.equal((await getCampaignById(c1.id)).status, "completed");
  assert.equal((await getCampaignById("camp-int-1")).status, "interrupted");
  assert.equal((await getCampaignById("camp-can-1")).status, "cancelled");
  assert.equal((await getCampaignById(pausedCamp.id)).status, "paused");
  assert.equal(getCampaignRecords(pausedCamp.id)[0].status, "sent");
});

test("tombstoneRowsInSheet flushes deleted status and propagates errors", async () => {
  process.env.CAMPAIGN_SHEET_WEBHOOK_URL = "https://script.google.com/macros/s/fake/exec";
  const postedBatches = [];
  global.fetch = async (url, opts) => {
    postedBatches.push(JSON.parse(opts.body));
    return { ok: true, status: 200, text: async () => "ok" };
  };

  const camp = await createCampaign({ templateName: "t_del", total: 1, queued: 1, status: "completed" });
  createCampaignRecipientRecords({
    campaignId: camp.id,
    templateName: "t_del",
    languageCode: "en_US",
    validRows: [{ phone: "919580174041", params: [] }],
    invalidRows: []
  });

  const delRes = deleteCampaignById(camp.id);
  assert.equal(delRes.deleted, true);
  await tombstoneRowsInSheet(delRes.deletedRecipients);

  const lastBatch = postedBatches[postedBatches.length - 1];
  assert.equal(lastBatch.rows[0].status, "deleted");

  // Failed sheet flush throws and keeps tombstone pending for retry
  global.fetch = async () => ({ ok: false, status: 500, text: async () => "boom" });
  await assert.rejects(
    () => tombstoneRowsInSheet([{ id: "r-retry", campaign_id: "c", status: "queued" }]),
    /500/
  );
  global.fetch = async () => ({ ok: true, status: 200, text: async () => "ok" });
  await flushCampaignSheetQueue();
});

test("recoverInterruptedCampaigns marks leftover processing campaigns as interrupted", async () => {
  const c1 = await createCampaign({ templateName: "t1", total: 1, queued: 1, status: "processing" });
  const c2 = await createCampaign({ templateName: "t2", total: 1, queued: 1, status: "completed" });

  assert.equal(recoverInterruptedCampaigns(), 1);
  assert.equal((await getCampaignById(c1.id)).status, "interrupted");
  assert.equal((await getCampaignById(c2.id)).status, "completed");
});

test("queueService handles retry exhaustion, inFlight dedup, log failures, pause/cancel, and monotonic webhooks", async () => {
  let sendAttempts = 0;
  configureQueueDeps({
    delayMs: 0,
    sleepFn: async () => {},
    logFn: async () => {
      throw new Error("Simulated disk log failure");
    },
    sendFn: async ({ phoneNumber }) => {
      sendAttempts += 1;
      if (phoneNumber === "919222222222") {
        throw new Error("Permanent Meta error");
      }
      return { data: { messages: [{ id: `wamid.${phoneNumber}` }] } };
    }
  });

  const camp = await createCampaign({ templateName: "q_test", total: 3, queued: 2, status: "processing" });
  const validRows = [
    { phone: "919111111111", params: ["A"] },
    { phone: "919222222222", params: ["B"] }
  ];
  const invalidRows = [{ phone: "123", params: ["Bad"], reason: "Invalid phone number" }];
  createCampaignRecipientRecords({
    campaignId: camp.id,
    templateName: "q_test",
    languageCode: "en_US",
    validRows,
    invalidRows
  });

  await enqueueCampaignMessages({
    campaignId: camp.id,
    templateName: "q_test",
    languageCode: "en_US",
    rows: validRows
  });

  // 1 attempt for 919111111111 + 3 attempts (initial + 2 retries) for 919222222222 = 4 attempts
  // Also confirms log failure did NOT trigger duplicate send for 919111111111!
  assert.equal(sendAttempts, 4);
  assert.equal(_getInFlightCount(), 0);

  const recs = getCampaignRecords(camp.id);
  const failedRec = recs.find((r) => r.phone === "919222222222");
  assert.equal(failedRec.status, "failed");
  assert.equal(failedRec.retryCount, 2);
  assert.equal(failedRec.errorReason, "Permanent Meta error");

  // Out-of-order webhook: delivered -> sent must NOT regress messages.status, and "unknown" phone must NOT overwrite
  await updateTrackedMessageStatus({ messageId: "wamid.919111111111", status: "delivered", recipientId: "919111111111", rawStatusEvent: {} });
  await updateTrackedMessageStatus({ messageId: "wamid.919111111111", status: "sent", recipientId: "unknown", rawStatusEvent: {} });

  const tracked = await getTrackedMessageById("wamid.919111111111");
  assert.equal(tracked.status, "delivered");
  assert.equal(tracked.phone, "919111111111");

  const finalCamp = await getCampaignById(camp.id);
  assert.equal(finalCamp.delivered, 1);
  assert.equal(finalCamp.failed, 2);
  assert.equal(finalCamp.status, "completed");

  // Mid-flight deduplication + cleanup verification
  let releaseFlight;
  const flightGate = new Promise((resolve) => {
    releaseFlight = resolve;
  });
  let midFlightSends = 0;

  configureQueueDeps({
    delayMs: 0,
    sleepFn: async () => {},
    logFn: async () => {},
    sendFn: async () => {
      midFlightSends += 1;
      await flightGate;
      return { data: { messages: [{ id: "wamid.flight" }] } };
    }
  });

  const campFlight = await createCampaign({ templateName: "f_test", total: 1, queued: 1, status: "processing" });
  const flightRows = [{ phone: "919888888888", params: [] }];
  createCampaignRecipientRecords({
    campaignId: campFlight.id,
    templateName: "f_test",
    languageCode: "en_US",
    validRows: flightRows,
    invalidRows: []
  });

  const pFlight = enqueueCampaignMessages({
    campaignId: campFlight.id,
    templateName: "f_test",
    languageCode: "en_US",
    rows: flightRows
  });

  // Yield a microtask so item 1 enters sendFn
  await Promise.resolve();
  assert.equal(_getInFlightCount(), 1);
  // Concurrent duplicate enqueue while in flight must be ignored
  enqueueCampaignMessages({
    campaignId: campFlight.id,
    templateName: "f_test",
    languageCode: "en_US",
    rows: flightRows
  });
  assert.equal(_getQueueLength(), 0);

  releaseFlight();
  await pFlight;
  assert.equal(midFlightSends, 1);
  assert.equal(_getInFlightCount(), 0);

  // Failed retry excludes invalid rows & clears inFlight properly
  const retried = requeueFailedRecipients(camp.id);
  assert.equal(retried.length, 1);
  assert.equal(retried[0].recordId, failedRec.id);
});

test("pauseCampaignQueue and cancelCampaignQueue halt queue cleanly", async () => {
  const camp2 = await createCampaign({ templateName: "p_test", total: 2, queued: 2, status: "processing" });
  const rows2 = [
    { phone: "919333333333", params: [] },
    { phone: "919444444444", params: [] }
  ];
  createCampaignRecipientRecords({
    campaignId: camp2.id,
    templateName: "p_test",
    languageCode: "en_US",
    validRows: rows2,
    invalidRows: []
  });

  configureQueueDeps({
    delayMs: 5,
    logFn: async () => {},
    sleepFn: async () => {
      pauseCampaignQueue(camp2.id);
    },
    sendFn: async ({ phoneNumber }) => ({ data: { messages: [{ id: `wamid.${phoneNumber}` }] } })
  });

  await enqueueCampaignMessages({
    campaignId: camp2.id,
    templateName: "p_test",
    languageCode: "en_US",
    rows: rows2
  });

  assert.equal(_getQueueLength(), 0);
  assert.equal((await getCampaignById(camp2.id)).status, "paused");

  const cancelled = cancelCampaignQueue(camp2.id);
  assert.equal(cancelled.status, "cancelled");
  assert.equal(
    getCampaignRecords(camp2.id).find((r) => r.phone === "919444444444").status,
    "cancelled"
  );
});

test("schedulerService claims due campaigns, guards concurrent ticks, and completes 0-queued scheduled campaigns", async () => {
  let releaseSend;
  const sendBlocked = new Promise((resolve) => {
    releaseSend = resolve;
  });
  const dispatched = [];

  configureQueueDeps({
    delayMs: 0,
    sleepFn: async () => {},
    logFn: async () => {},
    sendFn: async ({ phoneNumber }) => {
      dispatched.push(phoneNumber);
      await sendBlocked;
      return { data: { messages: [{ id: `wamid.${phoneNumber}` }] } };
    }
  });

  const dueCamp = await createCampaign({
    templateName: "due_tpl",
    total: 1,
    queued: 1,
    status: "scheduled",
    scheduledAt: "2026-12-01T10:00:00.000Z"
  });
  createCampaignRecipientRecords({
    campaignId: dueCamp.id,
    templateName: "due_tpl",
    languageCode: "en_US",
    validRows: [{ phone: "919666666666", params: [] }],
    invalidRows: []
  });

  // Invalid-only scheduled campaign -> completes with failed=1 and 0 sends
  const invalidOnlyCamp = await createCampaign({
    templateName: "inv_tpl",
    total: 1,
    queued: 0,
    status: "scheduled",
    scheduledAt: "2026-12-01T10:00:00.000Z"
  });
  createCampaignRecipientRecords({
    campaignId: invalidOnlyCamp.id,
    templateName: "inv_tpl",
    languageCode: "en_US",
    validRows: [],
    invalidRows: [{ phone: "123", params: [], reason: "Invalid phone number" }]
  });

  const futureCamp = await createCampaign({
    templateName: "future_tpl",
    total: 1,
    queued: 1,
    status: "scheduled",
    scheduledAt: "2026-12-20T10:00:00.000Z"
  });
  createCampaignRecipientRecords({
    campaignId: futureCamp.id,
    templateName: "future_tpl",
    languageCode: "en_US",
    validRows: [{ phone: "919777777777", params: [] }],
    invalidRows: []
  });

  // Overlap guard: concurrent ticks while running
  const [t1, t2] = await Promise.all([
    runSchedulerTick("2026-12-10T12:00:00.000Z"),
    runSchedulerTick("2026-12-10T12:00:00.000Z")
  ]);
  assert.equal(t1 + t2, 1);

  releaseSend();
  await drainQueue();

  assert.deepEqual(dispatched, ["919666666666"]);
  assert.equal((await getCampaignById(futureCamp.id)).status, "scheduled");
  const invCamp = await getCampaignById(invalidOnlyCamp.id);
  assert.equal(invCamp.status, "completed");
  assert.equal(invCamp.failed, 1);
});
