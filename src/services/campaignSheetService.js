const { get, run, transaction } = require("./dbService");
const { recomputeCampaignMetrics } = require("./campaignService");

const DEFAULT_CAMPAIGN_SHEET_URL =
  "https://script.google.com/macros/s/AKfycbzJCFgkDkQH2GZGIIA7eoLU3tR2g6NinIh_Ot741vHbhHerq2vJrK5cG29Ycl2At5ZM/exec";

const pendingUpserts = new Map();
let flushTimer = null;
let flushInFlight = null;

function getCampaignSheetWebhookUrl() {
  if (process.env.CAMPAIGN_SHEET_WEBHOOK_URL !== undefined) {
    return String(process.env.CAMPAIGN_SHEET_WEBHOOK_URL || "").trim();
  }
  return DEFAULT_CAMPAIGN_SHEET_URL;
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
      redirect: "follow",
      signal: AbortSignal.timeout(15000)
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

async function flushCampaignSheetQueue({ rethrowOnError = false } = {}) {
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

  let flushError = null;
  flushInFlight = (async () => {
    try {
      await postRowsToCampaignSheet(batch);
      console.log(
        `[campaign sheet] Synced ${batch.length} phone record(s) to Google Sheet`
      );
    } catch (error) {
      // Restore failed items unless newer entries already replaced them
      for (const item of batch) {
        if (!pendingUpserts.has(item.recordId)) {
          pendingUpserts.set(item.recordId, item);
        }
      }
      flushError = error;
      console.error("[campaign sheet] Sync error:", error.message || error);
    } finally {
      flushInFlight = null;
    }
  })();

  await flushInFlight;

  if (flushError && rethrowOnError) {
    throw flushError;
  }

  if (!flushError && pendingUpserts.size > 0) {
    await flushCampaignSheetQueue({ rethrowOnError });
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
    if (typeof flushTimer.unref === "function") {
      flushTimer.unref();
    }
  }
}

async function tombstoneRowsInSheet(deletedRows) {
  if (!Array.isArray(deletedRows) || deletedRows.length === 0) {
    return;
  }

  // Purge any older pending upserts for the same recordIds before writing tombstones
  for (const row of deletedRows) {
    const id = row.id || row.recordId;
    if (id) pendingUpserts.delete(id);
  }

  if (!getCampaignSheetWebhookUrl()) {
    return;
  }

  const nowIso = new Date().toISOString();
  const tombstones = deletedRows.map((row) => ({
    ...row,
    status: "deleted",
    updated_at: nowIso
  }));

  enqueueCampaignSheetUpsert(tombstones);
  await flushCampaignSheetQueue({ rethrowOnError: true });
}

function toIsoTimestamp(value, fallback) {
  const raw = String(value || "").trim();
  if (!raw) return fallback;
  const parsed = new Date(raw);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toISOString();
  }
  return raw;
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
    campaignCreatedAt: toIsoTimestamp(
      lookup.campaigncreatedat || lookup.createdat,
      nowIso
    ),
    createdAt: toIsoTimestamp(lookup.createdat, nowIso),
    updatedAt: toIsoTimestamp(lookup.updatedat || lookup.createdat, nowIso)
  };
}

function groupHydratedRows(rawRows) {
  const normalized = rawRows
    .map(normalizeIncomingSheetRow)
    .filter((row) => row && row.status !== "deleted");

  const campaignsMap = new Map();

  for (const row of normalized) {
    if (!campaignsMap.has(row.campaignId)) {
      campaignsMap.set(row.campaignId, {
        id: row.campaignId,
        templateName: row.templateName,
        languageCode: row.languageCode,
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

  return { campaignsMap, recordCount: normalized.length };
}

function deriveHydratedCampaignStatus(rows, existingCampaign) {
  const total = rows.length;
  const delivered = rows.filter(
    (r) => r.status === "delivered" || r.status === "read"
  ).length;
  const failed = rows.filter(
    (r) => r.status === "failed" || r.status === "invalid"
  ).length;
  const remainingQueued = rows.filter((r) => r.status === "queued").length;
  const cancelledCount = rows.filter((r) => r.status === "cancelled").length;

  if (existingCampaign?.status === "scheduled" && remainingQueued > 0) {
    return "scheduled";
  }
  if (existingCampaign?.status === "paused") {
    return "paused";
  }
  if (cancelledCount > 0 && remainingQueued === 0) {
    return "cancelled";
  }
  if (total > 0 && remainingQueued === 0 && delivered + failed >= total) {
    return "completed";
  }
  if (remainingQueued > 0) {
    return "interrupted";
  }
  return "processing";
}

function persistHydratedCampaignGroup(group) {
  const existingCampaign = get(
    "SELECT id, status FROM campaigns WHERE id = ?",
    [group.id]
  );
  const initialStatus = deriveHydratedCampaignStatus(group.rows, existingCampaign);
  const nowIso = new Date().toISOString();

  run(
    `
      INSERT INTO campaigns (
        id, template_name, language_code, status,
        total, queued, sent, delivered, failed, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, 0, 0, 0, 0, 0, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        template_name = COALESCE(NULLIF(campaigns.template_name, ''), excluded.template_name),
        language_code = COALESCE(campaigns.language_code, excluded.language_code),
        status = excluded.status,
        created_at = CASE
          WHEN datetime(campaigns.created_at) IS NULL AND datetime(excluded.created_at) IS NOT NULL
          THEN excluded.created_at
          ELSE campaigns.created_at
        END,
        updated_at = excluded.updated_at
    `,
    [
      group.id,
      group.templateName || "unknown",
      group.languageCode || "en_US",
      initialStatus,
      group.createdAt,
      nowIso
    ]
  );

  for (const row of group.rows) {
    run(
      `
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
        WHERE excluded.updated_at >= campaign_recipients.updated_at
      `,
      [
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
      ]
    );

    if (row.messageId) {
      run(
        `
          INSERT INTO messages (id, campaign_id, phone, status, retry_count, created_at)
          VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            phone = COALESCE(NULLIF(excluded.phone, ''), messages.phone),
            status = excluded.status,
            retry_count = excluded.retry_count
        `,
        [
          row.messageId,
          row.campaignId,
          row.phone,
          row.status,
          row.retryCount,
          row.createdAt
        ]
      );
    }
  }

  recomputeCampaignMetrics(group.id);
}

function hydrateRowsIntoSqlite(rawRows) {
  const { campaignsMap, recordCount } = groupHydratedRows(rawRows);

  if (recordCount === 0) {
    return { campaignsRestored: 0, recordsRestored: 0 };
  }

  const runTransaction = transaction(() => {
    for (const group of campaignsMap.values()) {
      persistHydratedCampaignGroup(group);
    }
  });

  runTransaction();

  return {
    campaignsRestored: campaignsMap.size,
    recordsRestored: recordCount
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
      redirect: "follow",
      signal: AbortSignal.timeout(15000)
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
  tombstoneRowsInSheet,
  hydrateCampaignsFromSheet,
  hydrateRowsIntoSqlite
};
