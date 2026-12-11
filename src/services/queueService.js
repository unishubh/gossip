const {
  getCampaignById,
  recomputeCampaignMetrics,
  transitionCampaignStatus
} = require("./campaignService");
const { logMessageResult } = require("./logService");
const { registerTrackedMessageSync } = require("./messageTrackingService");
const {
  markRecipientSentSync,
  markRecipientRetry,
  markRecipientFailedSync,
  cancelRemainingQueuedRecipientsSync
} = require("./campaignRecordService");
const { enqueueCampaignSheetUpsert } = require("./campaignSheetService");
const { sendCampaignMessage } = require("./messageService");
const { getWorkspaceSettings } = require("./settingsService");
const { transaction } = require("./dbService");
const { sleep } = require("../utils/time");

const RETRY_LIMIT = 2;

const queue = [];
const inFlightRecordIds = new Set();
let processing = false;
let activeDrainPromise = null;
let drainResolvers = [];

let queueDeps = {
  sendFn: sendCampaignMessage,
  sleepFn: sleep,
  logFn: logMessageResult,
  delayMs: null
};

function configureQueueDeps(overrides = {}) {
  queueDeps = {
    sendFn: overrides.sendFn || sendCampaignMessage,
    sleepFn: overrides.sleepFn || sleep,
    logFn: overrides.logFn || logMessageResult,
    delayMs: overrides.delayMs !== undefined ? overrides.delayMs : null
  };
}

function getEffectiveDelayMs() {
  if (typeof queueDeps.delayMs === "number" && queueDeps.delayMs >= 0) {
    return queueDeps.delayMs;
  }
  return getWorkspaceSettings().messageDelayMs;
}

async function safeLogMessageResult(entry) {
  try {
    await queueDeps.logFn(entry);
  } catch (err) {
    console.error("Failed to write campaign log:", err.message || err);
  }
}

function notifyDrainIfIdle() {
  if (!processing && queue.length === 0 && inFlightRecordIds.size === 0) {
    const resolvers = drainResolvers.splice(0, drainResolvers.length);
    for (const resolve of resolvers) {
      resolve();
    }
    activeDrainPromise = null;
  }
}

function drainQueue() {
  if (!processing && queue.length === 0 && inFlightRecordIds.size === 0) {
    return Promise.resolve();
  }
  if (!activeDrainPromise) {
    activeDrainPromise = new Promise((resolve) => {
      drainResolvers.push(resolve);
    });
  }
  return activeDrainPromise;
}

function enqueueCampaignMessages({
  campaignId,
  templateName,
  languageCode,
  parameterFormat = "POSITIONAL",
  paramNames = [],
  headerConfig = null,
  buttonConfig = null,
  rows = []
}) {
  const existingRecordIds = new Set(
    queue.map((item) => item.recordId).filter(Boolean)
  );
  let added = 0;

  for (const row of rows) {
    const recId = row.recordId || null;
    if (recId && (existingRecordIds.has(recId) || inFlightRecordIds.has(recId))) {
      continue;
    }
    if (recId) existingRecordIds.add(recId);

    queue.push({
      recordId: recId,
      campaignId,
      phoneNumber: row.phone,
      templateName,
      languageCode,
      parameterFormat,
      paramNames,
      headerConfig,
      buttonConfig,
      params: row.params,
      attempt: 0
    });
    added += 1;
  }

  console.log(
    `[campaign ${campaignId}] queued ${added} template message(s) for processing`
  );

  return processQueue().catch((error) => {
    console.error("Queue processor failed:", error.stack || error);
  });
}

function removeCampaignFromQueue(campaignId) {
  for (let i = queue.length - 1; i >= 0; i -= 1) {
    if (queue[i].campaignId === campaignId) {
      queue.splice(i, 1);
    }
  }
}

function pauseCampaignQueue(campaignId) {
  const tx = transaction(() => {
    const transitioned = transitionCampaignStatus(
      campaignId,
      ["processing"],
      "paused"
    );
    if (!transitioned) return null;
    removeCampaignFromQueue(campaignId);
    return recomputeCampaignMetrics(campaignId);
  });

  return tx();
}

function cancelCampaignQueue(campaignId) {
  let cancelledRawRows = [];
  const tx = transaction(() => {
    const transitioned = transitionCampaignStatus(
      campaignId,
      ["processing", "paused", "interrupted", "scheduled"],
      "cancelled"
    );
    if (!transitioned) return null;
    removeCampaignFromQueue(campaignId);
    cancelledRawRows = cancelRemainingQueuedRecipientsSync(
      campaignId,
      Array.from(inFlightRecordIds)
    );
    return recomputeCampaignMetrics(campaignId);
  });

  const result = tx();
  if (cancelledRawRows.length > 0) {
    enqueueCampaignSheetUpsert(cancelledRawRows);
  }
  return result;
}

async function handleQueueSendError(item, error) {
  const currentCampaign = await getCampaignById(item.campaignId);
  const isStillProcessing =
    currentCampaign && currentCampaign.status === "processing";

  if (isStillProcessing && item.attempt < RETRY_LIMIT) {
    const nextAttempt = item.attempt + 1;
    queue.push({
      ...item,
      attempt: nextAttempt
    });

    markRecipientRetry({
      recordId: item.recordId,
      retryCount: nextAttempt,
      errorReason: error.message
    });

    await safeLogMessageResult({
      campaignId: item.campaignId,
      phoneNumber: item.phoneNumber,
      status: "retry",
      attempt: nextAttempt,
      templateName: item.templateName,
      languageCode: item.languageCode,
      params: item.params,
      error: error.message,
      details: error.details || null
    });

    console.log(
      `[campaign ${item.campaignId}] retry ${nextAttempt}/${RETRY_LIMIT} scheduled for ${item.phoneNumber}`
    );
  } else if (isStillProcessing) {
    const failedRaw = transaction(() => {
      const updated = markRecipientFailedSync({
        recordId: item.recordId,
        retryCount: item.attempt,
        errorReason: error.message
      });
      recomputeCampaignMetrics(item.campaignId);
      return updated;
    })();

    if (failedRaw) {
      enqueueCampaignSheetUpsert(failedRaw);
    }

    await safeLogMessageResult({
      campaignId: item.campaignId,
      phoneNumber: item.phoneNumber,
      status: "failed",
      attempt: item.attempt + 1,
      templateName: item.templateName,
      languageCode: item.languageCode,
      params: item.params,
      error: error.message,
      details: error.details || null
    });

    console.log(
      `[campaign ${item.campaignId}] failed for ${item.phoneNumber} after ${
        item.attempt + 1
      } attempt(s)`
    );
  }

  console.error(
    `[campaign ${item.campaignId}] send error for ${item.phoneNumber}:`,
    error.stack || error
  );
}

async function processQueueItem(item) {
  const activeCampaign = await getCampaignById(item.campaignId);
  if (!activeCampaign || activeCampaign.status !== "processing") {
    return false;
  }

  try {
    const settings = getWorkspaceSettings();
    const response = await queueDeps.sendFn({
      phoneNumber: item.phoneNumber,
      templateName: item.templateName,
      languageCode: item.languageCode,
      parameterFormat: item.parameterFormat,
      paramNames: item.paramNames,
      headerConfig: item.headerConfig,
      buttonConfig: item.buttonConfig,
      defaultCountryCode: settings.defaultCountryCode,
      params: item.params
    });
    const messageId = response?.data?.messages?.[0]?.id || null;

    const sentRaw = transaction(() => {
      registerTrackedMessageSync({
        messageId,
        campaignId: item.campaignId,
        recipientId: item.phoneNumber,
        retryCount: item.attempt
      });

      const updated = markRecipientSentSync({
        recordId: item.recordId,
        messageId,
        retryCount: item.attempt
      });

      recomputeCampaignMetrics(item.campaignId);
      return updated;
    })();

    if (sentRaw) {
      enqueueCampaignSheetUpsert(sentRaw);
    }

    await safeLogMessageResult({
      campaignId: item.campaignId,
      phoneNumber: item.phoneNumber,
      status: "success",
      attempt: item.attempt + 1,
      messageId,
      templateName: item.templateName,
      languageCode: item.languageCode,
      params: item.params,
      response
    });

    console.log(
      `[campaign ${item.campaignId}] message sent phone=${item.phoneNumber} message_id=${messageId || "unknown"} attempt=${item.attempt + 1}`
    );
    return true;
  } catch (error) {
    await handleQueueSendError(item, error);
    return true;
  }
}

async function processQueue() {
  if (processing) {
    return;
  }

  processing = true;

  try {
    while (queue.length > 0) {
      const item = queue.shift();
      // Add to inFlightRecordIds immediately before any await to prevent microtask dedup race
      if (item.recordId) {
        inFlightRecordIds.add(item.recordId);
      }

      let attemptedSend = false;
      try {
        attemptedSend = await processQueueItem(item);
      } finally {
        if (item.recordId) {
          inFlightRecordIds.delete(item.recordId);
        }
      }

      if (attemptedSend && queue.length > 0) {
        const delay = getEffectiveDelayMs();
        if (delay > 0) {
          await queueDeps.sleepFn(delay);
        }
      }
    }
  } finally {
    processing = false;
    notifyDrainIfIdle();
  }
}

module.exports = {
  enqueueCampaignMessages,
  pauseCampaignQueue,
  cancelCampaignQueue,
  drainQueue,
  configureQueueDeps,
  _getQueueLength: () => queue.length,
  _getInFlightCount: () => inFlightRecordIds.size
};
