const db = require("../config/db");
const { all } = require("./dbService");

const CAMPAIGN_SHEET_WEBHOOK_URL =
  process.env.CAMPAIGN_SHEET_WEBHOOK_URL ||
  "https://script.google.com/macros/s/AKfycbzJCFgkDkQH2GZGIIA7eoLU3tR2g6NinIh_Ot741vHbhHerq2vJrK5cG29Ycl2At5ZM/exec";

const pendingUpserts = new Map();
let flushTimer = null;
let flushInFlight = null;

function getCampaignSheetWebhookUrl() {
  return CAMPAIGN_SHEET_WEBHOOK_URL.trim();
}

function formatRecordForSheet(row) {
  return {
    recordId: row.id || row.recordId,
    campaignId: row.campaign_id || row.campaignId,
    templateName: row.template_name || row.templateName || "",
    languageCode: row.language_code || row.languageCode || "en_US",
    phone: row.phone ? String(row.phone) : "",
    params:
      typeof row.params === "string"
        ? row.params
        : JSON.stringify(row.params || []),
    status: row.status || "queued",
    messageId: row.message_id || row.messageId || "",
    retryCount: Number(row.retry_count ?? row.retryCount ?? 0) || 0,
    errorReason: row.error_reason || row.errorReason || "",
    campaignCreatedAt:
      row.campaign_created_at || row.campaignCreatedAt || row.created_at || "",
    createdAt: row.created_at || row.createdAt || "",
    updatedAt: row.updated_at || row.updatedAt || ""
  };
}

async function postRowsToCampaignSheet(rows) {
  const webhookUrl = getCampaignSheetWebhookUrl();
  if (!webhookUrl || !Array.isArray(rows) || rows.length === 0) {
    return { success: false, reason: "NOT_CONFIGURED_OR_EMPTY" };
  }

  const normalizedRows = rows.map(formatRecordForSheet);
  const chunkSize = 100;

  for (let i = 0; i < normalizedRows.length; i += chunkSize) {
    const batch = normalizedRows.slice(i, i + chunkSize);
    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        action: "upsert_batch",
        rows: batch
      }),
      redirect: "follow"
    });

    const text = await response.text();
    if (!response.ok) {
      throw new Error(
        `Campaign Google Sheet sync failed (${response.status}): ${text}`
      );
    }
  }

  return { success: true, count: normalizedRows.length };
}

async function flushCampaignSheetQueue() {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }

  if (flushInFlight) {
    await flushInFlight;
    if (pendingUpserts.size === 0) {
      return;
    }
  }

  if (pendingUpserts.size === 0) {
    return;
  }

  const batch = Array.from(pendingUpserts.values());
  pendingUpserts.clear();

  flushInFlight = (async () => {
    try {
      await postRowsToCampaignSheet(batch);
      console.log(
        `[campaign sheet] Synced ${batch.length} phone record(s) to Google Sheet`
      );
    } catch (error) {
      console.error("[campaign sheet] Sync error:", error.message || error);
    } finally {
      flushInFlight = null;
    }
  })();

  await flushInFlight;

  if (pendingUpserts.size > 0) {
    await flushCampaignSheetQueue();
  }
}

function enqueueCampaignSheetUpsert(records) {
  if (!getCampaignSheetWebhookUrl()) {
    return;
  }

  const items = Array.isArray(records) ? records : [records];
  for (const item of items) {
    if (!item) continue;
    const formatted = formatRecordForSheet(item);
    if (!formatted.recordId) continue;
    pendingUpserts.set(formatted.recordId, formatted);
  }

  if (pendingUpserts.size === 0) {
    return;
  }

  if (!flushTimer) {
    flushTimer = setTimeout(() => {
      flushCampaignSheetQueue().catch((err) => {
        console.error("[campaign sheet] Flush failed:", err.message || err);
      });
    }, 350);
  }
}

function normalizeIncomingSheetRow(raw) {
  if (!raw || typeof raw !== "object") {
    return null;
  }

  const lookup = {};
  for (const [key, val] of Object.entries(raw)) {
    lookup[String(key).trim().toLowerCase().replace(/[\s_-]+/g, "")] = val;
  }

  const recordId = String(lookup.recordid || lookup.id || "").trim();
  const campaignId = String(lookup.campaignid || "").trim();
  const phone = String(lookup.phone || "").trim();

  if (!recordId || !campaignId) {
    return null;
  }

  const nowIso = new Date().toISOString();

  return {
    id: recordId,
    campaignId,
    templateName: String(lookup.templatename || lookup.template || "").trim(),
    languageCode:
      String(lookup.languagecode || lookup.language || "en_US").trim() ||
      "en_US",
    phone,
    params:
      typeof lookup.params === "string"
        ? lookup.params
        : JSON.stringify(lookup.params || []),
    status: String(lookup.status || "queued").trim().toLowerCase() || "queued",
    messageId: String(lookup.messageid || "").trim() || null,
    retryCount: Number(lookup.retrycount ?? lookup.retries ?? 0) || 0,
    errorReason: String(lookup.errorreason || lookup.error || "").trim() || null,
    campaignCreatedAt:
      String(lookup.campaigncreatedat || lookup.createdat || "").trim() ||
      nowIso,
    createdAt: String(lookup.createdat || "").trim() || nowIso,
    updatedAt:
      String(lookup.updatedat || lookup.createdat || "").trim() || nowIso
  };
}

function hydrateRowsIntoSqlite(rawRows) {
  const normalized = rawRows.map(normalizeIncomingSheetRow).filter(Boolean);

  if (normalized.length === 0) {
    return { campaignsRestored: 0, recordsRestored: 0 };
  }

  const campaignsMap = new Map();

  for (const row of normalized) {
    if (!campaignsMap.has(row.campaignId)) {
      campaignsMap.set(row.campaignId, {
        id: row.campaignId,
        templateName: row.templateName,
        createdAt: row.campaignCreatedAt || row.createdAt,
        rows: []
      });
    }
    const group = campaignsMap.get(row.campaignId);
    if (!group.templateName && row.templateName) {
      group.templateName = row.templateName;
    }
    group.rows.push(row);
  }

  const insertCampaign = db.prepare(`
    INSERT INTO campaigns (id, template_name, status, total, queued, sent, delivered, failed, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      template_name = excluded.template_name,
      status = excluded.status,
      total = excluded.total,
      queued = excluded.queued,
      sent = excluded.sent,
      delivered = excluded.delivered,
      failed = excluded.failed,
      created_at = excluded.created_at
  `);

  const insertRecipient = db.prepare(`
    INSERT INTO campaign_recipients (
      id, campaign_id, template_name, language_code, phone, params,
      status, message_id, retry_count, error_reason,
      campaign_created_at, created_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      template_name = excluded.template_name,
      language_code = excluded.language_code,
      phone = excluded.phone,
      params = excluded.params,
      status = excluded.status,
      message_id = excluded.message_id,
      retry_count = excluded.retry_count,
      error_reason = excluded.error_reason,
      campaign_created_at = excluded.campaign_created_at,
      updated_at = excluded.updated_at
  `);

  const insertMessage = db.prepare(`
    INSERT OR REPLACE INTO messages (id, campaign_id, phone, status, retry_count, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const runTransaction = db.transaction(() => {
    for (const group of campaignsMap.values()) {
      const total = group.rows.length;
      const queued = group.rows.filter((r) => r.status !== "invalid").length;
      const sent = group.rows.filter(
        (r) =>
          Boolean(r.messageId) ||
          r.status === "sent" ||
          r.status === "delivered" ||
          r.status === "read"
      ).length;
      const delivered = group.rows.filter(
        (r) => r.status === "delivered" || r.status === "read"
      ).length;
      const failed = group.rows.filter(
        (r) => r.status === "failed" || r.status === "invalid"
      ).length;
      const campaignStatus =
        total > 0 && delivered + failed >= total ? "completed" : "processing";

      insertCampaign.run(
        group.id,
        group.templateName || "unknown",
        campaignStatus,
        total,
        queued,
        sent,
        delivered,
        failed,
        group.createdAt
      );

      for (const row of group.rows) {
        insertRecipient.run(
          row.id,
          row.campaignId,
          row.templateName,
          row.languageCode,
          row.phone,
          row.params,
          row.status,
          row.messageId,
          row.retryCount,
          row.errorReason,
          row.campaignCreatedAt,
          row.createdAt,
          row.updatedAt
        );

        if (row.messageId) {
          insertMessage.run(
            row.messageId,
            row.campaignId,
            row.phone,
            row.status,
            row.retryCount,
            row.createdAt
          );
        }
      }
    }
  });

  runTransaction();

  return {
    campaignsRestored: campaignsMap.size,
    recordsRestored: normalized.length
  };
}

async function hydrateCampaignsFromSheet() {
  const webhookUrl = getCampaignSheetWebhookUrl();

  if (!webhookUrl) {
    return { campaignsRestored: 0, recordsRestored: 0 };
  }

  try {
    const readUrl = new URL(webhookUrl);
    if (!readUrl.searchParams.has("action")) {
      readUrl.searchParams.set("action", "read");
    }

    console.log("[campaign sheet] Reading campaign history from Google Sheet...");
    const response = await fetch(readUrl.toString(), {
      method: "GET",
      redirect: "follow"
    });

    const payload = await response.json().catch(() => null);
    const rawRows = Array.isArray(payload)
      ? payload
      : Array.isArray(payload?.data)
        ? payload.data
        : Array.isArray(payload?.rows)
          ? payload.rows
          : [];

    if (response.ok && rawRows.length > 0) {
      const result = hydrateRowsIntoSqlite(rawRows);
      console.log(
        `[campaign sheet] Hydrated ${result.campaignsRestored} campaign(s) and ${result.recordsRestored} phone record(s) into SQLite.`
      );
      return result;
    }

    if (!response.ok) {
      console.warn(
        `[campaign sheet] Google Sheet read returned status ${response.status}`
      );
    } else {
      console.log("[campaign sheet] Google Sheet is empty; nothing to hydrate.");
    }
  } catch (error) {
    console.error(
      "[campaign sheet] Failed to hydrate from Google Sheet:",
      error.message || error
    );
  }

  return { campaignsRestored: 0, recordsRestored: 0 };
}

module.exports = {
  getCampaignSheetWebhookUrl,
  enqueueCampaignSheetUpsert,
  flushCampaignSheetQueue,
  hydrateCampaignsFromSheet,
  hydrateRowsIntoSqlite
};
