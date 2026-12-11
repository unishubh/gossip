import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api/client";
import {
  formatDate,
  formatDeliveryRate,
  truncateId
} from "../../utils/formatters";
import ConfirmModal from "../ui/ConfirmModal";
import EmptyState from "../ui/EmptyState";
import SkeletonRows from "../ui/SkeletonRows";
import StatusBadge from "../ui/StatusBadge";

const RECORD_FILTERS = [
  { id: "all", label: "All" },
  { id: "delivered", label: "Delivered" },
  { id: "sent", label: "Sent" },
  { id: "queued", label: "Queued" },
  { id: "failed", label: "Failed" },
  { id: "invalid", label: "Invalid" },
  { id: "cancelled", label: "Cancelled" }
];

export default function LiveMonitorView({
  monitorId,
  onMonitorIdChange,
  campaigns = [],
  onCampaignsUpdated
}) {
  const [idInput, setIdInput] = useState(monitorId || "");
  const [campaign, setCampaign] = useState(null);
  const [records, setRecords] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [acting, setActing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false);
  const [copiedId, setCopiedId] = useState(false);

  const [recordFilter, setRecordFilter] = useState("all");
  const [recordSearch, setRecordSearch] = useState("");
  const requestSeqRef = useRef(0);
  const copyTimerRef = useRef(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (monitorId) {
      setIdInput(monitorId);
    } else {
      setIdInput("");
      if (campaigns.length > 0) {
        onMonitorIdChange?.(campaigns[0].id);
      }
    }
  }, [monitorId, campaigns, onMonitorIdChange]);

  const loadTelemetry = useCallback(
    async (targetId, { silent = false } = {}) => {
      const requestSeq = ++requestSeqRef.current;
      const cleanId = String(targetId || "").trim();
      if (!cleanId) {
        setCampaign(null);
        setRecords([]);
        setError("");
        setLoading(false);
        return;
      }

      if (!silent) {
        setLoading(true);
        setError("");
      }

      try {
        const [campRes, recRes] = await Promise.all([
          api.getCampaign(cleanId),
          api.getCampaignRecords(cleanId)
        ]);
        if (requestSeq !== requestSeqRef.current) return;
        setCampaign(campRes?.data || null);
        setRecords(Array.isArray(recRes?.data) ? recRes.data : []);
        setError("");
      } catch (err) {
        if (requestSeq !== requestSeqRef.current) return;
        if (!silent || err.status === 404) {
          setCampaign(null);
          setRecords([]);
        }
        if (err.status !== 401) {
          setError(err.message || "Failed to load campaign telemetry.");
        }
      } finally {
        if (!silent && requestSeq === requestSeqRef.current) {
          setLoading(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    setActionError("");
    setConfirmCancelOpen(false);
    loadTelemetry(monitorId);
  }, [monitorId, loadTelemetry]);

  useEffect(() => {
    if (!monitorId || campaign?.status !== "processing") return undefined;
    const interval = window.setInterval(() => {
      loadTelemetry(monitorId, { silent: true });
    }, 3000);
    return () => window.clearInterval(interval);
  }, [monitorId, campaign?.status, loadTelemetry]);

  const failureBreakdown = useMemo(() => {
    const counts = new Map();
    let retryableFailed = 0;
    let invalidCount = 0;

    for (const rec of records) {
      if (rec.status === "failed") {
        retryableFailed += 1;
        const reason = rec.errorReason?.trim() || "Send failed";
        counts.set(reason, (counts.get(reason) || 0) + 1);
      } else if (rec.status === "invalid") {
        invalidCount += 1;
        const reason = rec.errorReason?.trim() || "Invalid CSV row";
        counts.set(reason, (counts.get(reason) || 0) + 1);
      }
    }

    const topReasons = Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3);

    return {
      retryableFailed,
      invalidCount,
      topReasons
    };
  }, [records]);

  const filteredRecords = useMemo(() => {
    const q = recordSearch.trim().toLowerCase();
    return records.filter((rec) => {
      const statusOk =
        recordFilter === "all" ||
        String(rec.status || "").toLowerCase() === recordFilter;
      if (!statusOk) return false;
      if (!q) return true;
      return (
        String(rec.phone || "").toLowerCase().includes(q) ||
        String(rec.messageId || "").toLowerCase().includes(q) ||
        String(rec.errorReason || "").toLowerCase().includes(q)
      );
    });
  }, [records, recordFilter, recordSearch]);

  const handleLifecycleAction = async (actionFn) => {
    if (!campaign) return;
    setActing(true);
    setActionError("");
    try {
      await actionFn(campaign.id);
      await loadTelemetry(campaign.id, { silent: true });
      await onCampaignsUpdated?.();
    } catch (err) {
      setActionError(err.message || "Action failed.");
    } finally {
      setActing(false);
      setConfirmCancelOpen(false);
    }
  };

  const handleExport = async () => {
    if (!campaign) return;
    setExporting(true);
    setActionError("");
    try {
      await api.exportCampaignReport(campaign.id);
    } catch (err) {
      setActionError(err.message || "Failed to export report.");
    } finally {
      setExporting(false);
    }
  };

  const handleCopyId = async () => {
    if (!campaign?.id) return;
    try {
      await navigator.clipboard.writeText(campaign.id);
      setCopiedId(true);
      if (copyTimerRef.current) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => setCopiedId(false), 1500);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleLoadForm = (e) => {
    e.preventDefault();
    if (!idInput.trim()) return;
    onMonitorIdChange?.(idInput.trim());
  };

  const progressPct = useMemo(() => {
    if (!campaign || !campaign.total) return 0;
    const settled = (campaign.delivered || 0) + (campaign.failed || 0);
    return Math.min(100, Math.round((settled / campaign.total) * 100));
  }, [campaign]);

  const canPause = campaign?.status === "processing";
  const canResume =
    campaign?.status === "paused" || campaign?.status === "interrupted";
  const canCancel = ["processing", "paused", "interrupted", "scheduled"].includes(
    campaign?.status
  );
  const canRetryFailed =
    failureBreakdown.retryableFailed > 0 &&
    ["completed", "paused", "interrupted", "cancelled"].includes(campaign?.status);

  return (
    <div className="monitor-view-wrap">
      <section className="monitor-top-cockpit">
        <div className="cockpit-info">
          <h3>Select Broadcast</h3>
          <p>Choose a recent campaign or enter an exact Campaign ID.</p>
        </div>

        <form className="monitor-search-box" onSubmit={handleLoadForm}>
          {campaigns.length > 0 ? (
            <select
              className="select-input"
              aria-label="Choose campaign to monitor"
              value={monitorId || ""}
              onChange={(e) => {
                setIdInput(e.target.value);
                onMonitorIdChange?.(e.target.value);
              }}
            >
              {monitorId && !campaigns.some((c) => c.id === monitorId) ? (
                <option value={monitorId}>
                  Custom ID ({truncateId(monitorId, 8)})
                </option>
              ) : null}
              {campaigns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.templateName} · {c.status} ({truncateId(c.id, 8)})
                </option>
              ))}
            </select>
          ) : null}

          <input
            type="text"
            className="monitor-id-input"
            value={idInput}
            onChange={(e) => setIdInput(e.target.value)}
            placeholder="Paste Campaign UUID..."
            aria-label="Campaign ID input"
          />
          <button type="submit" className="check-status-btn" disabled={loading}>
            {loading ? "Loading..." : "Load"}
          </button>
        </form>
      </section>

      {error ? <div className="alert-banner error">{error}</div> : null}
      {actionError ? <div className="alert-banner error">{actionError}</div> : null}

      {loading && !campaign ? (
        <section className="glass-panel">
          <SkeletonRows rows={5} columns={5} />
        </section>
      ) : !campaign ? (
        <section className="glass-panel">
          <EmptyState
            title="No campaign selected"
            description="Launch a campaign or select an existing broadcast above to inspect delivery telemetry."
          />
        </section>
      ) : (
        <>
          <section className="gauge-card">
            <div className="gauge-header">
              <div style={{ minWidth: 0, flex: 1 }}>
                <span className="sub-label">Active Telemetry</span>
                <div className="gauge-status-title">
                  {campaign.templateName} ({campaign.languageCode})
                </div>
                <div className="id-copy-inline" style={{ marginTop: "0.4rem" }}>
                  <span className="id-code">{campaign.id}</span>
                  <button
                    type="button"
                    className="copy-mini-btn"
                    onClick={handleCopyId}
                  >
                    {copiedId ? "Copied" : "Copy"}
                  </button>
                  {campaign.scheduledAt && campaign.status === "scheduled" ? (
                    <span className="field-helper">
                      Scheduled for {formatDate(campaign.scheduledAt)}
                    </span>
                  ) : null}
                </div>
              </div>

              <div className="control-actions-bar">
                <StatusBadge status={campaign.status} />

                {canPause ? (
                  <button
                    type="button"
                    className="btn-warning"
                    disabled={acting}
                    onClick={() => handleLifecycleAction(api.pauseCampaign)}
                  >
                    Pause
                  </button>
                ) : null}

                {canResume ? (
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={acting}
                    onClick={() => handleLifecycleAction(api.resumeCampaign)}
                  >
                    Resume
                  </button>
                ) : null}

                {canCancel ? (
                  <button
                    type="button"
                    className="btn-danger"
                    disabled={acting}
                    onClick={() => setConfirmCancelOpen(true)}
                  >
                    Cancel
                  </button>
                ) : null}

                <button
                  type="button"
                  className="btn-secondary"
                  disabled={exporting}
                  onClick={handleExport}
                >
                  {exporting ? "Exporting..." : "Export Report (CSV)"}
                </button>
              </div>
            </div>

            <div className="big-progress-track" aria-label={`Completion ${progressPct}%`}>
              <div
                className="big-progress-fill"
                style={{ width: `${progressPct}%` }}
              />
            </div>

            <div className="telemetry-grid">
              <div className="telemetry-box">
                <span className="telemetry-label">Total</span>
                <strong className="telemetry-num neutral">{campaign.total || 0}</strong>
                <span className="telemetry-caption">Audience size</span>
              </div>

              <div className="telemetry-box">
                <span className="telemetry-label">Valid Queued</span>
                <strong className="telemetry-num neutral">{campaign.queued || 0}</strong>
                <span className="telemetry-caption">Eligible contacts</span>
              </div>

              <div className="telemetry-box">
                <span className="telemetry-label">Sent</span>
                <strong className="telemetry-num blue">{campaign.sent || 0}</strong>
                <span className="telemetry-caption">Accepted by Meta</span>
              </div>

              <div className="telemetry-box">
                <span className="telemetry-label">Delivered</span>
                <strong className="telemetry-num emerald">
                  {campaign.delivered || 0}
                </strong>
                <span className="telemetry-caption">
                  Rate {formatDeliveryRate(campaign.delivered, campaign.failed)}
                </span>
              </div>

              <div className="telemetry-box">
                <span className="telemetry-label">Failed / Invalid</span>
                <strong className="telemetry-num red">{campaign.failed || 0}</strong>
                <span className="telemetry-caption">
                  {failureBreakdown.retryableFailed} retryable ·{" "}
                  {failureBreakdown.invalidCount} invalid
                </span>
              </div>
            </div>

            {(failureBreakdown.retryableFailed > 0 ||
              failureBreakdown.invalidCount > 0) && (
              <div className="failure-strip">
                <div>
                  <strong>Failure Summary:</strong>{" "}
                  {failureBreakdown.topReasons.length > 0
                    ? failureBreakdown.topReasons
                        .map(([reason, count]) => `${reason} (${count})`)
                        .join(" · ")
                    : "Some messages failed during delivery."}
                  {failureBreakdown.retryableFailed === 0 &&
                  failureBreakdown.invalidCount > 0 ? (
                    <span> — Invalid CSV rows cannot be retried automatically.</span>
                  ) : null}
                </div>

                {canRetryFailed ? (
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={acting}
                    onClick={() => handleLifecycleAction(api.retryFailedCampaign)}
                  >
                    Retry {failureBreakdown.retryableFailed} Failed
                  </button>
                ) : null}
              </div>
            )}
          </section>

          <section className="glass-panel">
            <div className="glass-panel-header">
              <div className="panel-title-group">
                <h3>Recipient Telemetry ({filteredRecords.length})</h3>
                <p>Per-phone dispatch status, Meta message IDs, and error diagnostics.</p>
              </div>

              <div className="panel-controls">
                <div className="search-bar">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <circle cx="11" cy="11" r="8" />
                    <path d="m21 21-4.3-4.3" />
                  </svg>
                  <input
                    type="text"
                    value={recordSearch}
                    onChange={(e) => setRecordSearch(e.target.value)}
                    placeholder="Filter phone or reason..."
                    aria-label="Search recipient records"
                  />
                </div>
                <button
                  type="button"
                  className="refresh-button"
                  onClick={() => loadTelemetry(campaign.id)}
                >
                  Refresh
                </button>
              </div>
            </div>

            <div className="filter-chips" role="tablist" aria-label="Filter recipients by status">
              {RECORD_FILTERS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  role="tab"
                  aria-selected={recordFilter === opt.id}
                  className={`filter-chip ${recordFilter === opt.id ? "active" : ""}`}
                  onClick={() => setRecordFilter(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {filteredRecords.length === 0 ? (
              <EmptyState
                title="No matching recipient records"
                description="Change your status filter or clear the search box to inspect other recipients."
                actionLabel={
                  recordFilter !== "all" || recordSearch ? "Reset filters" : undefined
                }
                onAction={
                  recordFilter !== "all" || recordSearch
                    ? () => {
                        setRecordFilter("all");
                        setRecordSearch("");
                      }
                    : undefined
                }
              />
            ) : (
              <>
                <div className="desktop-table-wrap">
                  <div className="records-data-table" role="table" aria-label="Recipient records">
                    <div className="records-table-head" role="row">
                      <span role="columnheader">Phone</span>
                      <span role="columnheader">Status</span>
                      <span role="columnheader">Parameters</span>
                      <span role="columnheader">Message ID / Error</span>
                      <span role="columnheader">Updated</span>
                    </div>

                    {filteredRecords.map((rec) => {
                      const cleanErr = rec.errorReason?.trim() || "";
                      const detailText = cleanErr
                        ? cleanErr
                        : rec.messageId
                          ? truncateId(rec.messageId, 18)
                          : rec.status === "failed" || rec.status === "invalid"
                            ? "Delivery failed"
                            : rec.status === "cancelled"
                              ? "Cancelled before dispatch"
                              : "Pending dispatch";
                      const isErrText = Boolean(
                        cleanErr || rec.status === "failed" || rec.status === "invalid"
                      );

                      return (
                        <div key={rec.id} className="records-table-row" role="row">
                          <span role="cell" className="mono-id">+{rec.phone}</span>
                          <div role="cell">
                            <StatusBadge status={rec.status} />
                          </div>
                          <span role="cell" className="record-params-cell">
                            {Array.isArray(rec.params) && rec.params.length > 0
                              ? rec.params.join(", ")
                              : "—"}
                          </span>
                          <span
                            role="cell"
                            className={`record-details-cell ${isErrText ? "is-error" : ""}`}
                          >
                            {detailText}
                          </span>
                          <span role="cell" className="created-text">
                            {formatDate(rec.updatedAt || rec.createdAt)}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="mobile-card-list">
                  {filteredRecords.map((rec) => (
                    <div key={rec.id} className="mobile-data-card">
                      <div className="mobile-card-top">
                        <strong className="mono-id">+{rec.phone}</strong>
                        <StatusBadge status={rec.status} />
                      </div>
                      {Array.isArray(rec.params) && rec.params.length > 0 ? (
                        <div className="field-helper">
                          Params: {rec.params.join(", ")}
                        </div>
                      ) : null}
                      {rec.errorReason ? (
                        <div className="field-error-hint">{rec.errorReason}</div>
                      ) : rec.messageId ? (
                        <div className="field-helper mono-id">
                          {truncateId(rec.messageId, 20)}
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              </>
            )}
          </section>
        </>
      )}

      <ConfirmModal
        open={confirmCancelOpen}
        title="Cancel Remaining Broadcast?"
        description="Unsent queued recipients will be marked as cancelled and cannot be resumed afterward. Already dispatched messages are unaffected."
        confirmLabel="Yes, Cancel Campaign"
        variant="danger"
        loading={acting}
        onCancel={() => setConfirmCancelOpen(false)}
        onConfirm={() => handleLifecycleAction(api.cancelCampaign)}
      />
    </div>
  );
}
