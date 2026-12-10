const { all, transaction } = require("./dbService");
const {
  getCampaignById,
  recomputeCampaignMetrics,
  transitionCampaignStatus
} = require("./campaignService");
const { getQueuedRecipientsForCampaign } = require("./campaignRecordService");
const { enqueueCampaignMessages } = require("./queueService");

const SCHEDULER_INTERVAL_MS = 30000;
let intervalId = null;
let isTickRunning = false;

async function claimDueCampaignBatch(nowIso) {
  return transaction(() => {
    const dueRows = all(
      `
        SELECT id
        FROM campaigns
        WHERE status = 'scheduled'
          AND scheduled_at IS NOT NULL
          AND datetime(scheduled_at) <= datetime(?)
        ORDER BY datetime(scheduled_at) ASC
      `,
      [nowIso]
    );

    const claimedJobs = [];
    for (const row of dueRows) {
      const claimed = transitionCampaignStatus(
        row.id,
        ["scheduled"],
        "processing"
      );
      if (!claimed) continue;

      const queuedRows = getQueuedRecipientsForCampaign(claimed.id);
      if (queuedRows.length === 0) {
        recomputeCampaignMetrics(claimed.id);
        transitionCampaignStatus(claimed.id, ["processing"], "completed");
        continue;
      }

      claimedJobs.push({ campaign: claimed, queuedRows });
    }

    return claimedJobs;
  })();
}

async function runSchedulerTick(nowIso = new Date().toISOString()) {
  if (isTickRunning) {
    return 0;
  }

  isTickRunning = true;
  let launchedCount = 0;

  try {
    const claimedJobs = await claimDueCampaignBatch(nowIso);

    for (const job of claimedJobs) {
      try {
        const latest = await getCampaignById(job.campaign.id);
        if (!latest || latest.status !== "processing") {
          continue;
        }
        enqueueCampaignMessages({
          campaignId: latest.id,
          templateName: latest.templateName,
          languageCode: latest.languageCode,
          parameterFormat: latest.parameterFormat,
          paramNames: latest.paramNames,
          headerConfig: latest.headerConfig,
          buttonConfig: latest.buttonConfig,
          rows: job.queuedRows
        });
        launchedCount += 1;
      } catch (err) {
        console.error(
          `[scheduler] Failed to enqueue campaign ${job.campaign.id}:`,
          err.stack || err
        );
      }
    }
  } finally {
    isTickRunning = false;
  }

  return launchedCount;
}

function startScheduler() {
  if (intervalId) return;
  intervalId = setInterval(() => {
    runSchedulerTick().catch((err) => {
      console.error("[scheduler] Tick failed:", err.stack || err);
    });
  }, SCHEDULER_INTERVAL_MS);
  if (typeof intervalId.unref === "function") {
    intervalId.unref();
  }
}

function stopScheduler() {
  if (intervalId) {
    clearInterval(intervalId);
    intervalId = null;
  }
}

module.exports = {
  startScheduler,
  stopScheduler,
  runSchedulerTick
};
