const { recomputeCampaignMetrics } = require("./campaignService");
const {
  STATUS_RANK,
  isValidStatus,
  isUsableRecipientPhone,
  updateRecipientFromWebhookSync
} = require("./campaignRecordService");
const { enqueueCampaignSheetUpsert } = require("./campaignSheetService");
const { all, get, run, transaction } = require("./dbService");

function registerTrackedMessageSync({
  messageId,
  campaignId,
  recipientId,
  retryCount = 0
}) {
  if (!messageId) {
    return null;
  }

  run(
    `
      INSERT INTO messages (id, campaign_id, phone, status, retry_count)
      VALUES (?, ?, ?, 'sent', ?)
      ON CONFLICT(id) DO UPDATE SET
        phone = COALESCE(NULLIF(excluded.phone, ''), messages.phone),
        status = CASE
          WHEN messages.status IN ('delivered', 'read', 'failed') THEN messages.status
          ELSE 'sent'
        END,
        retry_count = excluded.retry_count
    `,
    [messageId, campaignId, recipientId, retryCount]
  );

  return get(
    `
      SELECT id, campaign_id, phone, status, retry_count, created_at
      FROM messages
      WHERE id = ?
    `,
    [messageId]
  );
}

async function registerTrackedMessage(args) {
  try {
    return registerTrackedMessageSync(args);
  } catch (error) {
    console.error("Failed to register tracked message:", error.stack || error);
    return null;
  }
}

async function getTrackedMessageById(messageId) {
  if (!messageId) return null;
  try {
    return get(
      `
        SELECT id, campaign_id, phone, status, retry_count, created_at
        FROM messages
        WHERE id = ?
      `,
      [messageId]
    );
  } catch (error) {
    console.error("Failed to load tracked message:", error.stack || error);
    return null;
  }
}

async function updateTrackedMessageStatus({
  messageId,
  status,
  recipientId,
  rawStatusEvent
}) {
  if (!messageId || !isValidStatus(status)) {
    return null;
  }

  let updatedRecipientRaw = null;

  try {
    const tx = transaction(() => {
      const trackedMessage = get(
        `
          SELECT id, campaign_id, phone, status, retry_count, created_at
          FROM messages
          WHERE id = ?
        `,
        [messageId]
      );

      if (!trackedMessage) {
        return null;
      }

      run(
        `
          INSERT INTO message_status_events (message_id, status, recipient_id, raw_payload)
          VALUES (?, ?, ?, ?)
        `,
        [messageId, status, recipientId, JSON.stringify(rawStatusEvent || null)]
      );

      const currentRank = STATUS_RANK[trackedMessage.status] ?? 0;
      const nextRank = STATUS_RANK[status];
      const nextStatus =
        nextRank >= currentRank ? status : trackedMessage.status;
      const safePhone = isUsableRecipientPhone(recipientId)
        ? recipientId.trim()
        : null;

      run(
        `
          UPDATE messages
          SET status = ?,
              phone = COALESCE(?, phone)
          WHERE id = ?
        `,
        [nextStatus, safePhone, messageId]
      );

      updatedRecipientRaw = updateRecipientFromWebhookSync({
        messageId,
        status,
        recipientId,
        rawStatusEvent
      });

      recomputeCampaignMetrics(trackedMessage.campaign_id);
      return true;
    });

    const found = tx();
    if (!found) {
      return null;
    }

    if (updatedRecipientRaw) {
      enqueueCampaignSheetUpsert(updatedRecipientRaw);
    }

    return getTrackedMessageById(messageId);
  } catch (error) {
    console.error("Failed to update tracked message status:", error.stack || error);
    return null;
  }
}

async function getMessageStatusEvents(messageId) {
  try {
    return all(
      `
        SELECT id, message_id, status, recipient_id, raw_payload, created_at
        FROM message_status_events
        WHERE message_id = ?
        ORDER BY created_at ASC, id ASC
      `,
      [messageId]
    );
  } catch (error) {
    console.error("Failed to load message status events:", error.stack || error);
    return [];
  }
}

module.exports = {
  registerTrackedMessageSync,
  registerTrackedMessage,
  updateTrackedMessageStatus,
  getTrackedMessageById,
  getMessageStatusEvents
};
