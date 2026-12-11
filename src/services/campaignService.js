const { randomUUID } = require("crypto");
const { all, get, run, transaction } = require("./dbService");

function safeParseJson(raw, fallback) {
  if (raw === undefined || raw === null || raw === "") {
    return fallback;
  }
  if (typeof raw === "object") {
    return raw;
  }
  try {
    return JSON.parse(raw);
  } catch (e) {
    return fallback;
  }
}

function shouldCompleteCampaign({
  status,
  total,
  delivered,
  failed,
  remainingQueued = 0
}) {
  return (
    status === "processing" &&
    total > 0 &&
    remainingQueued === 0 &&
    delivered + failed >= total
  );
}

function mapCampaignRow(row) {
  if (!row) {
    return null;
  }

  const parsedParamNames = safeParseJson(row.param_names, []);

  return {
    id: row.id,
    templateName: row.template_name,
    languageCode: row.language_code || "en_US",
    parameterFormat: row.parameter_format || "POSITIONAL",
    paramNames: Array.isArray(parsedParamNames) ? parsedParamNames : [],
    headerConfig: safeParseJson(row.header_config, null),
    buttonConfig: safeParseJson(row.button_config, null),
    audienceId: row.audience_id || null,
    status: row.status,
    total: row.total || 0,
    queued: row.queued || 0,
    sent: row.sent || 0,
    delivered: row.delivered || 0,
    failed: row.failed || 0,
    success: row.sent || 0,
    scheduledAt: row.scheduled_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at || row.created_at
  };
}

const CAMPAIGN_SELECT_COLUMNS = `
  id, template_name, language_code, parameter_format, param_names,
  header_config, button_config, audience_id, status,
  total, queued, sent, delivered, failed,
  scheduled_at, created_at, updated_at
`;

async function createCampaign(options) {
  if (!options || typeof options !== "object") {
    throw new Error("Campaign payload is required");
  }

  const {
    templateName,
    languageCode = "en_US",
    parameterFormat = "POSITIONAL",
    paramNames = [],
    headerConfig = null,
    buttonConfig = null,
    audienceId = null,
    scheduledAt = null,
    total,
    queued = total,
    status = "processing"
  } = options;

  if (typeof templateName !== "string" || !templateName.trim()) {
    throw new Error("templateName must be a non-empty string");
  }
  if (!Number.isInteger(total) || total < 0) {
    throw new Error("total must be a non-negative integer");
  }
  if (!Number.isInteger(queued) || queued < 0) {
    throw new Error("queued must be a non-negative integer");
  }

  const id = randomUUID();
  const nowIso = new Date().toISOString();

  await run(
    `
      INSERT INTO campaigns (
        id, template_name, language_code, parameter_format, param_names,
        header_config, button_config, audience_id,
        status, total, queued, sent, delivered, failed,
        scheduled_at, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?, ?, ?)
    `,
    [
      id,
      templateName.trim(),
      String(languageCode || "en_US").trim() || "en_US",
      String(parameterFormat || "POSITIONAL").toUpperCase(),
      JSON.stringify(Array.isArray(paramNames) ? paramNames : []),
      headerConfig ? JSON.stringify(headerConfig) : null,
      buttonConfig ? JSON.stringify(buttonConfig) : null,
      audienceId || null,
      status || "processing",
      total,
      queued,
      scheduledAt || null,
      nowIso,
      nowIso
    ]
  );

  return getCampaignById(id);
}

function getCampaignByIdSync(id) {
  if (!id || typeof id !== "string") {
    return null;
  }
  const row = get(`SELECT ${CAMPAIGN_SELECT_COLUMNS} FROM campaigns WHERE id = ?`, [
    id
  ]);
  return mapCampaignRow(row);
}

async function getCampaignById(id) {
  try {
    return getCampaignByIdSync(id);
  } catch (error) {
    console.error("Failed to load campaign:", error.stack || error);
    return null;
  }
}

async function listCampaigns() {
  try {
    const rows = await all(
      `
        SELECT ${CAMPAIGN_SELECT_COLUMNS}
        FROM campaigns
        ORDER BY datetime(created_at) DESC, id DESC
      `
    );

    return rows.map(mapCampaignRow);
  } catch (error) {
    console.error("Failed to list campaigns:", error.stack || error);
    return [];
  }
}

function getCampaignSummary() {
  const row = get(
    `
      SELECT
        COUNT(*) as totalCampaigns,
        COALESCE(SUM(sent), 0) as totalSent,
        COALESCE(SUM(delivered), 0) as totalDelivered,
        COALESCE(SUM(failed), 0) as totalFailed
      FROM campaigns
    `
  );

  const totalDelivered = row?.totalDelivered || 0;
  const totalFailed = row?.totalFailed || 0;
  const decided = totalDelivered + totalFailed;
  const deliveryRate =
    decided > 0 ? Math.round((totalDelivered / decided) * 100) : null;

  return {
    totalCampaigns: row?.totalCampaigns || 0,
    totalSent: row?.totalSent || 0,
    totalDelivered,
    totalFailed,
    deliveryRate
  };
}

function recomputeCampaignMetrics(id) {
  if (!id || typeof id !== "string") {
    return null;
  }

  const tx = transaction((campaignId) => {
    const campaign = get(
      `SELECT ${CAMPAIGN_SELECT_COLUMNS} FROM campaigns WHERE id = ?`,
      [campaignId]
    );
    if (!campaign) return null;

    const stats = get(
      `
        SELECT
          COUNT(*) as total,
          COALESCE(SUM(CASE WHEN status != 'invalid' THEN 1 ELSE 0 END), 0) as queued,
          COALESCE(SUM(CASE WHEN message_id IS NOT NULL OR status IN ('sent', 'delivered', 'read') THEN 1 ELSE 0 END), 0) as sent,
          COALESCE(SUM(CASE WHEN status IN ('delivered', 'read') THEN 1 ELSE 0 END), 0) as delivered,
          COALESCE(SUM(CASE WHEN status IN ('failed', 'invalid') THEN 1 ELSE 0 END), 0) as failed,
          COALESCE(SUM(CASE WHEN status = 'queued' THEN 1 ELSE 0 END), 0) as remainingQueued
        FROM campaign_recipients
        WHERE campaign_id = ?
      `,
      [campaignId]
    );

    if (!stats || stats.total === 0) {
      return mapCampaignRow(campaign);
    }

    const nextStatus = shouldCompleteCampaign({
      status: campaign.status,
      total: stats.total,
      delivered: stats.delivered,
      failed: stats.failed,
      remainingQueued: stats.remainingQueued
    })
      ? "completed"
      : campaign.status;

    const nowIso = new Date().toISOString();
    run(
      `
        UPDATE campaigns
        SET total = ?,
            queued = ?,
            sent = ?,
            delivered = ?,
            failed = ?,
            status = ?,
            updated_at = ?
        WHERE id = ?
      `,
      [
        stats.total,
        stats.queued,
        stats.sent,
        stats.delivered,
        stats.failed,
        nextStatus,
        nowIso,
        campaignId
      ]
    );

    return mapCampaignRow(
      get(`SELECT ${CAMPAIGN_SELECT_COLUMNS} FROM campaigns WHERE id = ?`, [
        campaignId
      ])
    );
  });

  return tx(id);
}

function deleteCampaignById(id) {
  if (!id || typeof id !== "string") {
    return { deleted: false, reason: "NOT_FOUND", deletedRecipients: [] };
  }

  const tx = transaction((campaignId) => {
    const existing = get("SELECT id, status FROM campaigns WHERE id = ?", [
      campaignId
    ]);
    if (!existing) {
      return { deleted: false, reason: "NOT_FOUND", deletedRecipients: [] };
    }
    if (existing.status === "processing") {
      return { deleted: false, reason: "ACTIVE_CAMPAIGN", deletedRecipients: [] };
    }

    const deletedRecipients = all(
      `
        SELECT
          id, campaign_id, template_name, language_code, phone, params,
          status, message_id, retry_count, error_reason,
          campaign_created_at, created_at, updated_at
        FROM campaign_recipients
        WHERE campaign_id = ?
      `,
      [campaignId]
    );

    run(
      `
        DELETE FROM message_status_events
        WHERE message_id IN (SELECT id FROM messages WHERE campaign_id = ?)
      `,
      [campaignId]
    );
    run("DELETE FROM messages WHERE campaign_id = ?", [campaignId]);
    run("DELETE FROM campaign_recipients WHERE campaign_id = ?", [campaignId]);
    run("DELETE FROM campaigns WHERE id = ?", [campaignId]);

    return { deleted: true, deletedRecipients };
  });

  return tx(id);
}

function transitionCampaignStatus(id, fromStatuses, toStatus) {
  if (!id || typeof id !== "string" || !Array.isArray(fromStatuses) || fromStatuses.length === 0) {
    return null;
  }

  const placeholders = fromStatuses.map(() => "?").join(", ");
  const nowIso = new Date().toISOString();
  const res = run(
    `
      UPDATE campaigns
      SET status = ?,
          updated_at = ?
      WHERE id = ? AND status IN (${placeholders})
    `,
    [toStatus, nowIso, id, ...fromStatuses]
  );

  if (res.changes === 0) {
    return null;
  }

  return mapCampaignRow(
    get(`SELECT ${CAMPAIGN_SELECT_COLUMNS} FROM campaigns WHERE id = ?`, [id])
  );
}

function getRawCampaignRecipients(campaignId) {
  if (!campaignId || typeof campaignId !== "string") {
    return [];
  }
  return all(
    `
      SELECT
        id, campaign_id, template_name, language_code, phone, params,
        status, message_id, retry_count, error_reason,
        campaign_created_at, created_at, updated_at
      FROM campaign_recipients
      WHERE campaign_id = ?
    `,
    [campaignId]
  );
}

function updateCampaignConfigs(id, { headerConfig, buttonConfig } = {}) {
  if (!id || typeof id !== "string") return null;

  const updates = [];
  const params = [];

  if (headerConfig !== undefined) {
    updates.push("header_config = ?");
    params.push(headerConfig ? JSON.stringify(headerConfig) : null);
  }
  if (buttonConfig !== undefined) {
    updates.push("button_config = ?");
    params.push(buttonConfig ? JSON.stringify(buttonConfig) : null);
  }
  if (updates.length === 0) {
    return mapCampaignRow(
      get(`SELECT ${CAMPAIGN_SELECT_COLUMNS} FROM campaigns WHERE id = ?`, [id])
    );
  }

  updates.push("updated_at = ?");
  params.push(new Date().toISOString(), id);

  run(`UPDATE campaigns SET ${updates.join(", ")} WHERE id = ?`, params);

  return mapCampaignRow(
    get(`SELECT ${CAMPAIGN_SELECT_COLUMNS} FROM campaigns WHERE id = ?`, [id])
  );
}

function recoverInterruptedCampaigns() {
  const nowIso = new Date().toISOString();
  const result = run(
    `
      UPDATE campaigns
      SET status = 'interrupted',
          updated_at = ?
      WHERE status = 'processing'
    `,
    [nowIso]
  );

  if (result.changes > 0) {
    console.log(
      `[startup recovery] Marked ${result.changes} interrupted campaign(s).`
    );
  }

  return result.changes;
}

async function setCampaignStatus(id, status) {
  if (!id || typeof id !== "string") return;
  const nowIso = new Date().toISOString();
  await run(
    `
      UPDATE campaigns
      SET status = ?,
          updated_at = ?
      WHERE id = ?
    `,
    [status, nowIso, id]
  );
  console.log(`[campaign ${id}] DB update status=${status}`);
}

async function incrementCampaignSent(id) {
  if (!id || typeof id !== "string") return;
  const nowIso = new Date().toISOString();
  await run(
    `
      UPDATE campaigns
      SET sent = sent + 1,
          updated_at = ?
      WHERE id = ? AND status = 'processing'
    `,
    [nowIso, id]
  );
  console.log(`[campaign ${id}] DB update sent=sent+1`);
}

function incrementAndCheckCompletion(id, column) {
  if (!id || typeof id !== "string") return;
  if (column !== "failed" && column !== "delivered") {
    throw new Error(`Invalid counter column: ${column}`);
  }

  const tx = transaction((campaignId) => {
    const nowIso = new Date().toISOString();
    run(
      `
        UPDATE campaigns
        SET ${column} = ${column} + 1,
            updated_at = ?
        WHERE id = ?
      `,
      [nowIso, campaignId]
    );
    console.log(`[campaign ${campaignId}] DB update ${column}=${column}+1`);

    const campaign = get(
      `SELECT ${CAMPAIGN_SELECT_COLUMNS} FROM campaigns WHERE id = ?`,
      [campaignId]
    );
    if (!campaign) return;

    const remainingRow = get(
      "SELECT COUNT(*) as count FROM campaign_recipients WHERE campaign_id = ? AND status = 'queued'",
      [campaignId]
    );
    const remainingQueued = remainingRow?.count || 0;

    if (
      shouldCompleteCampaign({
        status: campaign.status,
        total: campaign.total || 0,
        delivered: campaign.delivered || 0,
        failed: campaign.failed || 0,
        remainingQueued
      })
    ) {
      run("UPDATE campaigns SET status = 'completed', updated_at = ? WHERE id = ?", [
        nowIso,
        campaignId
      ]);
      console.log(`[campaign ${campaignId}] DB update status=completed`);
    }
  });

  tx(id);
}

async function incrementCampaignFailed(id) {
  incrementAndCheckCompletion(id, "failed");
}

async function incrementCampaignDelivered(id) {
  incrementAndCheckCompletion(id, "delivered");
}

module.exports = {
  createCampaign,
  getCampaignByIdSync,
  getCampaignById,
  listCampaigns,
  getCampaignSummary,
  recomputeCampaignMetrics,
  deleteCampaignById,
  getRawCampaignRecipients,
  updateCampaignConfigs,
  transitionCampaignStatus,
  recoverInterruptedCampaigns,
  setCampaignStatus,
  incrementCampaignSent,
  incrementCampaignDelivered,
  incrementCampaignFailed,
  shouldCompleteCampaign
};
