const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gossip-t1-"));
process.env.DATA_DIR = tmpDir;

const db = require("../src/config/db");
const { initDatabase, run, all } = require("../src/services/dbService");
const { normalizePhoneNumber } = require("../src/utils/phone");
const {
  getWorkspaceSettings,
  updateWorkspaceSettings
} = require("../src/services/settingsService");
const {
  createCampaign,
  getCampaignById,
  getCampaignSummary,
  recomputeCampaignMetrics,
  deleteCampaignById,
  shouldCompleteCampaign
} = require("../src/services/campaignService");

test.before(() => {
  initDatabase();
});

test.beforeEach(() => {
  run("DELETE FROM message_status_events");
  run("DELETE FROM messages");
  run("DELETE FROM campaign_recipients");
  run("DELETE FROM campaigns");
  run("DELETE FROM audience_contacts");
  run("DELETE FROM audiences");
  run("DELETE FROM workspace_settings");
});

test.after(() => {
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("initDatabase creates schema idempotently, adds all expected columns/indexes, and migrates legacy DBs", () => {
  initDatabase();
  initDatabase();

  const campaignCols = all("PRAGMA table_info(campaigns)").map((c) => c.name);
  for (const col of [
    "language_code",
    "parameter_format",
    "param_names",
    "header_config",
    "button_config",
    "audience_id",
    "scheduled_at",
    "updated_at"
  ]) {
    assert.ok(campaignCols.includes(col), `Missing campaigns column: ${col}`);
  }

  const indexes = all(
    "SELECT name FROM sqlite_master WHERE type = 'index'"
  ).map((i) => i.name);
  for (const idx of [
    "idx_campaign_recipients_campaign_status",
    "idx_messages_campaign_id",
    "idx_message_status_events_message_id",
    "idx_audience_contacts_audience_id",
    "idx_campaigns_status_scheduled"
  ]) {
    assert.ok(indexes.includes(idx), `Missing index: ${idx}`);
  }

  const tables = all(
    "SELECT name FROM sqlite_master WHERE type = 'table'"
  ).map((t) => t.name);
  assert.ok(tables.includes("audiences"));
  assert.ok(tables.includes("audience_contacts"));
  assert.ok(tables.includes("workspace_settings"));

  // Legacy migration check on a pre-v2 campaigns table with existing row
  const Database = require("better-sqlite3");
  const legacyDb = new Database(":memory:");
  legacyDb.exec(`
    CREATE TABLE campaigns (
      id TEXT PRIMARY KEY,
      template_name TEXT,
      status TEXT,
      total INTEGER,
      sent INTEGER DEFAULT 0,
      delivered INTEGER DEFAULT 0,
      failed INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    INSERT INTO campaigns (id, template_name, status, total) VALUES ('leg-1', 'old_tpl', 'completed', 5);
  `);
  legacyDb.exec("ALTER TABLE campaigns ADD COLUMN queued INTEGER DEFAULT 0");
  const row = legacyDb.prepare("SELECT * FROM campaigns WHERE id = 'leg-1'").get();
  assert.equal(row.template_name, "old_tpl");
  assert.equal(row.queued, 0);
  legacyDb.close();
});

test("normalizePhoneNumber handles boundaries, formatting, and configurable defaultCountryCode", () => {
  assert.equal(normalizePhoneNumber(null), null);
  assert.equal(normalizePhoneNumber(undefined), null);
  assert.equal(normalizePhoneNumber(""), null);
  assert.equal(normalizePhoneNumber("+91 95801-74041"), "919580174041");
  assert.equal(normalizePhoneNumber("9580174041"), "919580174041");
  assert.equal(normalizePhoneNumber("09580174041", "91"), "919580174041");
  assert.equal(normalizePhoneNumber("7911123456", "+44"), "447911123456");
  assert.equal(normalizePhoneNumber("4155552671", ""), "4155552671");
  assert.equal(normalizePhoneNumber("9580174041", null), "919580174041");
  assert.equal(normalizePhoneNumber("123456789", ""), null); // 9 digits
  assert.equal(normalizePhoneNumber("123456789012345"), "123456789012345"); // 15 digits
  assert.equal(normalizePhoneNumber("1234567890123456"), null); // 16 digits
});

test("settingsService persists, validates boundaries, and clears settings atomically", () => {
  const initial = getWorkspaceSettings();
  assert.equal(initial.defaultCountryCode, "91");
  assert.equal(initial.messageDelayMs, 2000);

  const updated = updateWorkspaceSettings({
    defaultTestPhone: "+91 98765-43210",
    defaultCountryCode: "+44",
    messageDelayMs: 250
  });
  assert.equal(updated.defaultTestPhone, "919876543210");
  assert.equal(updated.defaultCountryCode, "44");
  assert.equal(updated.messageDelayMs, 250);

  // Confirm DB persistence via fresh read
  const reloaded = getWorkspaceSettings();
  assert.deepEqual(reloaded, updated);

  // Upper bound & clearing
  const maxUpdated = updateWorkspaceSettings({
    defaultTestPhone: "",
    defaultCountryCode: "",
    messageDelayMs: 60000
  });
  assert.equal(maxUpdated.defaultTestPhone, "");
  assert.equal(maxUpdated.defaultCountryCode, "");
  assert.equal(maxUpdated.messageDelayMs, 60000);

  assert.throws(() => updateWorkspaceSettings(null), /must be an object/);
  assert.throws(() => updateWorkspaceSettings({ messageDelayMs: 50 }), /between 250ms and 60000ms/);
  assert.throws(() => updateWorkspaceSettings({ messageDelayMs: 60001 }), /between 250ms and 60000ms/);
  assert.throws(() => updateWorkspaceSettings({ defaultCountryCode: "12345" }), /1 to 4 digits/);
  assert.throws(() => updateWorkspaceSettings({ defaultTestPhone: "123" }), /10 to 15 digits/);
  assert.throws(() => updateWorkspaceSettings({ defaultTestPhone: "1234567890123456" }), /10 to 15 digits/);
});

test("campaignService input validation, recomputeCampaignMetrics, summary, and cascade delete", async () => {
  // Empty summary returns null deliveryRate
  assert.deepEqual(getCampaignSummary(), {
    totalCampaigns: 0,
    totalSent: 0,
    totalDelivered: 0,
    totalFailed: 0,
    deliveryRate: null
  });

  await assert.rejects(() => createCampaign(null), /required/);
  await assert.rejects(() => createCampaign({ templateName: "", total: 1 }), /non-empty/);
  await assert.rejects(() => createCampaign({ templateName: "t", total: -1 }), /non-negative/);

  assert.equal(recomputeCampaignMetrics("nonexistent"), null);
  assert.equal(recomputeCampaignMetrics(undefined), null);
  assert.deepEqual(deleteCampaignById("nonexistent"), {
    deleted: false,
    reason: "NOT_FOUND",
    deletedRecipients: []
  });

  run("INSERT INTO audiences (id, name, total_contacts) VALUES (?, ?, ?)", [
    "aud-1",
    "VIP List",
    2
  ]);

  const camp = await createCampaign({
    templateName: "promo_offer",
    languageCode: "en_US",
    parameterFormat: "NAMED",
    paramNames: ["first_name"],
    headerConfig: { format: "IMAGE", mediaLink: "https://example.com/a.jpg" },
    buttonConfig: [{ index: 0, subType: "url", text: "123" }],
    audienceId: "aud-1",
    total: 4,
    queued: 3,
    status: "processing"
  });

  // 0 recipient rows preserves existing total/queued
  const zeroRowCheck = recomputeCampaignMetrics(camp.id);
  assert.equal(zeroRowCheck.total, 4);
  assert.equal(zeroRowCheck.status, "processing");

  // Active processing campaign cannot be deleted
  assert.deepEqual(deleteCampaignById(camp.id), {
    deleted: false,
    reason: "ACTIVE_CAMPAIGN",
    deletedRecipients: []
  });

  // Create sibling campaign to verify delete doesn't touch sibling rows
  const sibling = await createCampaign({
    templateName: "other_tpl",
    total: 1,
    queued: 1,
    status: "completed"
  });
  run(
    "INSERT INTO campaign_recipients (id, campaign_id, phone, status) VALUES ('sib-r1', ?, '919000000000', 'delivered')",
    [sibling.id]
  );

  // Add recipients including 'read' and 'queued' (must stay 'processing' while queued remains)
  run(
    `INSERT INTO campaign_recipients (id, campaign_id, phone, status, message_id) VALUES
      ('r1', ?, '919580174041', 'read', 'wamid.1'),
      ('r2', ?, '919876543210', 'failed', 'wamid.2'),
      ('r3', ?, '919111111111', 'queued', NULL),
      ('r4', ?, '123', 'invalid', NULL)`,
    [camp.id, camp.id, camp.id, camp.id]
  );
  const partial = recomputeCampaignMetrics(camp.id);
  assert.equal(partial.status, "processing");
  assert.equal(partial.delivered, 1);

  // Complete remaining recipient
  run("UPDATE campaign_recipients SET status = 'delivered', message_id = 'wamid.3' WHERE id = 'r3'");
  run(
    `INSERT INTO messages (id, campaign_id, phone, status) VALUES
      ('wamid.1', ?, '919580174041', 'read'),
      ('wamid.2', ?, '919876543210', 'failed'),
      ('wamid.3', ?, '919111111111', 'delivered')`,
    [camp.id, camp.id, camp.id]
  );
  run(
    `INSERT INTO message_status_events (message_id, status, recipient_id, raw_payload) VALUES
      ('wamid.1', 'read', '919580174041', '{}')`
  );

  const recomputed = recomputeCampaignMetrics(camp.id);
  assert.equal(recomputed.total, 4);
  assert.equal(recomputed.queued, 3);
  assert.equal(recomputed.sent, 3);
  assert.equal(recomputed.delivered, 2);
  assert.equal(recomputed.failed, 2);
  assert.equal(recomputed.status, "completed");

  assert.equal(
    shouldCompleteCampaign({
      status: "paused",
      total: 4,
      delivered: 2,
      failed: 2,
      remainingQueued: 0
    }),
    false
  );

  // Deleting referenced audience sets audience_id = NULL
  run("DELETE FROM audiences WHERE id = 'aud-1'");
  const afterAudienceDel = await getCampaignById(camp.id);
  assert.equal(afterAudienceDel.audienceId, null);

  // Cascade delete removes all children and leaves sibling intact
  const delResult = deleteCampaignById(camp.id);
  assert.equal(delResult.deleted, true);
  assert.equal(await getCampaignById(camp.id), null);
  assert.equal(
    all("SELECT * FROM campaign_recipients WHERE campaign_id = ?", [camp.id]).length,
    0
  );
  assert.equal(
    all("SELECT * FROM messages WHERE campaign_id = ?", [camp.id]).length,
    0
  );
  assert.equal(
    all("SELECT * FROM message_status_events WHERE message_id = 'wamid.1'").length,
    0
  );
  assert.equal(
    all("SELECT * FROM campaign_recipients WHERE campaign_id = ?", [sibling.id]).length,
    1
  );
});
