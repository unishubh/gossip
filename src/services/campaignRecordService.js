const { randomUUID } = require("crypto");
const db = require("../config/db");
const { all, get, run } = require("./dbService");
const { enqueueCampaignSheetUpsert } = require("./campaignSheetService");

const STATUS_RANK = {
  invalid: 0,
  queued: 1,
  sent: 2,
  delivered: 3,
  read: 4,
  failed: 5
};

function parseParamsField(rawParams) {
  if (!rawParams) return [];
  if (Array.isArray(rawParams)) return rawParams;
  try {
    const parsed = JSON.parse(rawParams);
    return Array.isArray(parsed) ? parsed : [String(rawParams)];
  } catch (e) {
    return [String(rawParams)];
  }
}

function mapRecipientRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    campaignId: row.campaign_id,
    templateName: row.template_name,
    languageCode: row.language_code,
    phone: row.phone,
    params: parseParamsField(row.params),
    status: row.status,
    messageId: row.message_id || null,
    retryCount: row.retry_count || 0,
    errorReason: row.error_reason || null,
    campaignCreatedAt: row.campaign_created_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function createCampaignRecipientRecords({
  campaignId,
  templateName,
  languageCode,
  campaignCreatedAt,
  validRows = [],
  invalidRows = []
}) {
  const nowIso = new Date().toISOString();
  const createdRecords = [];

  const insertStmt = db.prepare(`
    INSERT INTO campaign_recipients (
      id, campaign_id, template_name, language_code, phone, params,
      status, message_id, retry_count, error_reason,
      campaign_created_at, created_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, ?, ?, ?)
  `);

  const insertTx = db.transaction(() => {
    for (const invalid of invalidRows) {
      const id = randomUUID();
      const paramsJson = JSON.stringify(invalid.params || []);
      const reason = invalid.reason || "Invalid phone number";
      const phone = invalid.phone === undefined || invalid.phone === null ? "" : String(invalid.phone);

      insertStmt.run(
        id,
        campaignId,
        templateName,
        languageCode,
        phone,
        paramsJson,
        "invalid",
        reason,
        campaignCreatedAt || nowIso,
        nowIso,
        nowIso
      );

      createdRecords.push({
        id,
        campaign_id: campaignId,
        template_name: templateName,
        language_code: languageCode,
        phone,
        params: paramsJson,
        status: "invalid",
        message_id: "",
        retry_count: 0,
        error_reason: reason,
        campaign_created_at: campaignCreatedAt || nowIso,
        created_at: nowIso,
        updated_at: nowIso
      });
    }

    for (const row of validRows) {
      const id = row.recordId || randomUUID();
      row.recordId = id;
      const paramsJson = JSON.stringify(row.params || []);

      insertStmt.run(
        id,
        campaignId,
        templateName,
        languageCode,
        row.phone,
        paramsJson,
        "queued",
        null,
        campaignCreatedAt || nowIso,
        nowIso,
        nowIso
      );

      createdRecords.push({
        id,
        campaign_id: campaignId,
        template_name: templateName,
        language_code: languageCode,
        phone: row.phone,
        params: paramsJson,
        status: "queued",
        message_id: "",
        retry_count: 0,
        error_reason: "",
        campaign_created_at: campaignCreatedAt || nowIso,
        created_at: nowIso,
        updated_at: nowIso
      });
    }
  });

  insertTx();

  if (createdRecords.length > 0) {
    enqueueCampaignSheetUpsert(createdRecords);
  }

  return createdRecords;
}

function getRawRecipientById(recordId) {
  if (!recordId) return null;
  return get(
    `
      SELECT
        id, campaign_id, template_name, language_code, phone, params,
        status, message_id, retry_count, error_reason,
        campaign_created_at, created_at, updated_at
      FROM campaign_recipients
      WHERE id = ?
    `,
    [recordId]
  );
}

function markRecipientSent({ recordId, messageId, retryCount = 0 }) {
  if (!recordId) return null;
  const nowIso = new Date().toISOString();

  run(
    `
      UPDATE campaign_recipients
      SET status = CASE
            WHEN status IN ('delivered', 'read', 'failed') THEN status
            ELSE 'sent'
          END,
          message_id = COALESCE(?, message_id),
          retry_count = ?,
          error_reason = NULL,
          updated_at = ?
      WHERE id = ?
    `,
    [messageId || null, retryCount, nowIso, recordId]
  );

  const updated = getRawRecipientById(recordId);
  if (updated) {
    enqueueCampaignSheetUpsert(updated);
  }
  return mapRecipientRow(updated);
}

function markRecipientRetry({ recordId, retryCount, errorReason }) {
  if (!recordId) return null;
  const nowIso = new Date().toISOString();

  run(
    `
      UPDATE campaign_recipients
      SET retry_count = ?,
          error_reason = ?,
          updated_at = ?
      WHERE id = ?
    `,
    [retryCount, errorReason || null, nowIso, recordId]
  );

  const updated = getRawRecipientById(recordId);
  if (updated) {
    enqueueCampaignSheetUpsert(updated);
  }
  return mapRecipientRow(updated);
}

function markRecipientFailed({ recordId, retryCount, errorReason }) {
  if (!recordId) return null;
  const nowIso = new Date().toISOString();

  run(
    `
      UPDATE campaign_recipients
      SET status = 'failed',
          retry_count = ?,
          error_reason = ?,
          updated_at = ?
      WHERE id = ?
    `,
    [retryCount, errorReason || "Message send failed", nowIso, recordId]
  );

  const updated = getRawRecipientById(recordId);
  if (updated) {
    enqueueCampaignSheetUpsert(updated);
  }
  return mapRecipientRow(updated);
}

function extractWebhookErrorReason(rawStatusEvent) {
  const errors = rawStatusEvent?.errors;
  if (!Array.isArray(errors) || errors.length === 0) {
    return null;
  }

  return errors
    .map((err) =>
      [err.code, err.title, err.message, err.error_data?.details]
        .filter(Boolean)
        .join(" - ")
    )
    .filter(Boolean)
    .join("; ");
}

function updateRecipientFromWebhook({
  messageId,
  status,
  recipientId,
  rawStatusEvent
}) {
  if (!messageId) return null;

  const current = get(
    `
      SELECT
        id, campaign_id, template_name, language_code, phone, params,
        status, message_id, retry_count, error_reason,
        campaign_created_at, created_at, updated_at
      FROM campaign_recipients
      WHERE message_id = ?
    `,
    [messageId]
  );

  if (!current) {
    return null;
  }

  const currentRank = STATUS_RANK[current.status] ?? 0;
  const nextRank = STATUS_RANK[status] ?? 0;
  const nextStatus = nextRank >= currentRank ? status : current.status;
  const errorReason = extractWebhookErrorReason(rawStatusEvent);
  const nowIso = new Date().toISOString();

  run(
    `
      UPDATE campaign_recipients
      SET status = ?,
          phone = COALESCE(?, phone),
          error_reason = COALESCE(?, error_reason),
          updated_at = ?
      WHERE id = ?
    `,
    [nextStatus, recipientId || null, errorReason, nowIso, current.id]
  );

  const updated = getRawRecipientById(current.id);
  if (updated) {
    enqueueCampaignSheetUpsert(updated);
  }
  return mapRecipientRow(updated);
}

function getCampaignRecords(campaignId) {
  const rows = all(
    `
      SELECT
        id, campaign_id, template_name, language_code, phone, params,
        status, message_id, retry_count, error_reason,
        campaign_created_at, created_at, updated_at
      FROM campaign_recipients
      WHERE campaign_id = ?
      ORDER BY datetime(created_at) ASC, id ASC
    `,
    [campaignId]
  );

  return rows.map(mapRecipientRow);
}

function listAllCampaignRecords() {
  const rows = all(
    `
      SELECT
        id, campaign_id, template_name, language_code, phone, params,
        status, message_id, retry_count, error_reason,
        campaign_created_at, created_at, updated_at
      FROM campaign_recipients
      ORDER BY datetime(COALESCE(campaign_created_at, created_at)) DESC,
               datetime(created_at) ASC,
               id ASC
    `
  );

  return rows.map(mapRecipientRow);
}

module.exports = {
  createCampaignRecipientRecords,
  markRecipientSent,
  markRecipientRetry,
  markRecipientFailed,
  updateRecipientFromWebhook,
  getCampaignRecords,
  listAllCampaignRecords
};
