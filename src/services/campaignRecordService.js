const { randomUUID } = require("crypto");
const { all, get, run, transaction } = require("./dbService");
const { enqueueCampaignSheetUpsert } = require("./campaignSheetService");

const STATUS_RANK = {
  invalid: 0,
  queued: 1,
  cancelled: 1,
  sent: 2,
  delivered: 3,
  read: 4,
  failed: 5
};

const RECIPIENT_SELECT_COLUMNS = `
  id, campaign_id, template_name, language_code, phone, params,
  status, message_id, retry_count, error_reason,
  campaign_created_at, created_at, updated_at
`;

function isValidStatus(status) {
  return (
    typeof status === "string" &&
    Object.prototype.hasOwnProperty.call(STATUS_RANK, status)
  );
}

function isUsableRecipientPhone(recipientId) {
  return (
    typeof recipientId === "string" &&
    recipientId.trim() !== "" &&
    recipientId.trim().toLowerCase() !== "unknown"
  );
}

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

function getRawRecipientById(recordId) {
  if (!recordId) return null;
  return get(
    `SELECT ${RECIPIENT_SELECT_COLUMNS} FROM campaign_recipients WHERE id = ?`,
    [recordId]
  );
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
  const rowsToInsert = [
    ...invalidRows.map((invalid) => ({
      id: randomUUID(),
      phone:
        invalid.phone === undefined || invalid.phone === null
          ? ""
          : String(invalid.phone),
      paramsJson: JSON.stringify(invalid.params || []),
      status: "invalid",
      errorReason: invalid.reason || "Invalid phone number",
      sourceRow: null
    })),
    ...validRows.map((row) => {
      const id = row.recordId || randomUUID();
      row.recordId = id;
      return {
        id,
        phone: row.phone,
        paramsJson: JSON.stringify(row.params || []),
        status: "queued",
        errorReason: null,
        sourceRow: row
      };
    })
  ];

  const createdRawRows = [];

  const insertTx = transaction(() => {
    for (const item of rowsToInsert) {
      run(
        `
          INSERT INTO campaign_recipients (
            id, campaign_id, template_name, language_code, phone, params,
            status, message_id, retry_count, error_reason,
            campaign_created_at, created_at, updated_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, ?, ?, ?)
        `,
        [
          item.id,
          campaignId,
          templateName,
          languageCode,
          item.phone,
          item.paramsJson,
          item.status,
          item.errorReason,
          campaignCreatedAt || nowIso,
          nowIso,
          nowIso
        ]
      );

      createdRawRows.push({
        id: item.id,
        campaign_id: campaignId,
        template_name: templateName,
        language_code: languageCode,
        phone: item.phone,
        params: item.paramsJson,
        status: item.status,
        message_id: null,
        retry_count: 0,
        error_reason: item.errorReason,
        campaign_created_at: campaignCreatedAt || nowIso,
        created_at: nowIso,
        updated_at: nowIso
      });
    }
  });

  insertTx();

  if (createdRawRows.length > 0) {
    enqueueCampaignSheetUpsert(createdRawRows);
  }

  return createdRawRows.map(mapRecipientRow);
}

function markRecipientSentSync({ recordId, messageId, retryCount = 0 }) {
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

  return getRawRecipientById(recordId);
}

function markRecipientSent(args) {
  const raw = markRecipientSentSync(args);
  if (raw) {
    enqueueCampaignSheetUpsert(raw);
  }
  return mapRecipientRow(raw);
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
      WHERE id = ? AND status = 'queued'
    `,
    [retryCount, errorReason || null, nowIso, recordId]
  );

  const raw = getRawRecipientById(recordId);
  if (raw) {
    enqueueCampaignSheetUpsert(raw);
  }
  return mapRecipientRow(raw);
}

function markRecipientFailedSync({ recordId, retryCount, errorReason }) {
  if (!recordId) return null;
  const nowIso = new Date().toISOString();

  run(
    `
      UPDATE campaign_recipients
      SET status = 'failed',
          retry_count = ?,
          error_reason = ?,
          updated_at = ?
      WHERE id = ? AND status = 'queued'
    `,
    [retryCount, errorReason || "Message send failed", nowIso, recordId]
  );

  return getRawRecipientById(recordId);
}

function markRecipientFailed(args) {
  const raw = markRecipientFailedSync(args);
  if (raw) {
    enqueueCampaignSheetUpsert(raw);
  }
  return mapRecipientRow(raw);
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

function updateRecipientFromWebhookSync({
  messageId,
  status,
  recipientId,
  rawStatusEvent
}) {
  if (!messageId || !isValidStatus(status)) return null;

  const current = get(
    `SELECT ${RECIPIENT_SELECT_COLUMNS} FROM campaign_recipients WHERE message_id = ?`,
    [messageId]
  );

  if (!current) {
    return null;
  }

  const currentRank = STATUS_RANK[current.status] ?? 0;
  const nextRank = STATUS_RANK[status];
  const nextStatus = nextRank >= currentRank ? status : current.status;
  const errorReason = extractWebhookErrorReason(rawStatusEvent);
  const safePhone = isUsableRecipientPhone(recipientId) ? recipientId.trim() : null;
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
    [nextStatus, safePhone, errorReason, nowIso, current.id]
  );

  return getRawRecipientById(current.id);
}

function updateRecipientFromWebhook(args) {
  const raw = updateRecipientFromWebhookSync(args);
  if (raw) {
    enqueueCampaignSheetUpsert(raw);
  }
  return mapRecipientRow(raw);
}

function getQueuedRecipientsForCampaign(campaignId) {
  const rows = all(
    `
      SELECT ${RECIPIENT_SELECT_COLUMNS}
      FROM campaign_recipients
      WHERE campaign_id = ? AND status = 'queued'
      ORDER BY datetime(created_at) ASC, id ASC
    `,
    [campaignId]
  );

  return rows.map((row) => ({
    recordId: row.id,
    phone: row.phone,
    params: parseParamsField(row.params)
  }));
}

function cancelRemainingQueuedRecipientsSync(campaignId, excludeRecordIds = []) {
  const nowIso = new Date().toISOString();
  const excluded = Array.isArray(excludeRecordIds)
    ? excludeRecordIds.filter(Boolean)
    : [];
  const exclusionClause =
    excluded.length > 0
      ? `AND id NOT IN (${excluded.map(() => "?").join(", ")})`
      : "";

  const targetRows = all(
    `SELECT id FROM campaign_recipients WHERE campaign_id = ? AND status = 'queued' ${exclusionClause}`,
    [campaignId, ...excluded]
  );

  if (targetRows.length === 0) return [];

  const targetIds = targetRows.map((r) => r.id);
  const idPlaceholders = targetIds.map(() => "?").join(", ");

  run(
    `
      UPDATE campaign_recipients
      SET status = 'cancelled',
          updated_at = ?
      WHERE id IN (${idPlaceholders}) AND status = 'queued'
    `,
    [nowIso, ...targetIds]
  );

  return all(
    `SELECT ${RECIPIENT_SELECT_COLUMNS} FROM campaign_recipients WHERE id IN (${idPlaceholders})`,
    targetIds
  );
}

function cancelRemainingQueuedRecipients(campaignId, excludeRecordIds = []) {
  const updatedRaw = transaction(() =>
    cancelRemainingQueuedRecipientsSync(campaignId, excludeRecordIds)
  )();
  if (updatedRaw.length > 0) {
    enqueueCampaignSheetUpsert(updatedRaw);
  }
  return updatedRaw.map(mapRecipientRow);
}

function requeueFailedRecipientsSync(campaignId) {
  const failedRows = all(
    "SELECT id FROM campaign_recipients WHERE campaign_id = ? AND status = 'failed'",
    [campaignId]
  );
  if (failedRows.length === 0) return [];

  const nowIso = new Date().toISOString();
  const targetIds = failedRows.map((r) => r.id);
  const idPlaceholders = targetIds.map(() => "?").join(", ");

  run(
    `
      UPDATE campaign_recipients
      SET status = 'queued',
          message_id = NULL,
          error_reason = NULL,
          updated_at = ?
      WHERE id IN (${idPlaceholders}) AND status = 'failed'
    `,
    [nowIso, ...targetIds]
  );

  return all(
    `
      SELECT ${RECIPIENT_SELECT_COLUMNS}
      FROM campaign_recipients
      WHERE id IN (${idPlaceholders}) AND status = 'queued'
      ORDER BY datetime(created_at) ASC, id ASC
    `,
    targetIds
  );
}

function requeueFailedRecipients(campaignId) {
  const updatedRaw = transaction(() =>
    requeueFailedRecipientsSync(campaignId)
  )();

  if (updatedRaw.length > 0) {
    enqueueCampaignSheetUpsert(updatedRaw);
  }

  return updatedRaw.map((row) => ({
    recordId: row.id,
    phone: row.phone,
    params: parseParamsField(row.params)
  }));
}

function getCampaignRecords(campaignId) {
  const rows = all(
    `
      SELECT ${RECIPIENT_SELECT_COLUMNS}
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
      SELECT ${RECIPIENT_SELECT_COLUMNS}
      FROM campaign_recipients
      ORDER BY datetime(COALESCE(campaign_created_at, created_at)) DESC,
               datetime(created_at) ASC,
               id ASC
    `
  );

  return rows.map(mapRecipientRow);
}

module.exports = {
  STATUS_RANK,
  isValidStatus,
  isUsableRecipientPhone,
  createCampaignRecipientRecords,
  markRecipientSentSync,
  markRecipientSent,
  markRecipientRetry,
  markRecipientFailedSync,
  markRecipientFailed,
  updateRecipientFromWebhookSync,
  updateRecipientFromWebhook,
  getQueuedRecipientsForCampaign,
  cancelRemainingQueuedRecipientsSync,
  cancelRemainingQueuedRecipients,
  requeueFailedRecipientsSync,
  requeueFailedRecipients,
  getCampaignRecords,
  listAllCampaignRecords
};
