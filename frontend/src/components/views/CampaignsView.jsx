import React, { useEffect, useMemo, useRef, useState } from "react";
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

const FILTER_OPTIONS = [
  { id: "all", label: "All" },
  { id: "processing", label: "Processing" },
  { id: "scheduled", label: "Scheduled" },
  { id: "paused", label: "Paused" },
  { id: "completed", label: "Completed" },
  { id: "interrupted", label: "Interrupted" },
  { id: "cancelled", label: "Cancelled" }
];

export default function CampaignsView({
  campaigns = [],
  summary = null,
  loading = false,
  error = "",
  onRefresh,
  onOpenMonitor,
  onCreateCampaign,
  onSendTest
}) {
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [copiedId, setCopiedId] = useState("");
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [actionError, setActionError] = useState("");
  const copyTimerRef = useRef(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const computedSummary = useMemo(() => {
    if (summary) return summary;
    const totalSent = campaigns.reduce((acc, c) => acc + (c.sent || 0), 0);
    const totalDelivered = campaigns.reduce(
      (acc, c) => acc + (c.delivered || 0),
      0
    );
    const totalFailed = campaigns.reduce((acc, c) => acc + (c.failed || 0), 0);
    const decided = totalDelivered + totalFailed;
    return {
      totalCampaigns: campaigns.length,
      totalSent,
      totalDelivered,
      totalFailed,
      deliveryRate:
        decided > 0 ? Math.round((totalDelivered / decided) * 100) : null
    };
  }, [campaigns, summary]);

  const activeCount = useMemo(
    () => campaigns.filter((c) => c.status === "processing").length,
    [campaigns]
  );
  const scheduledCount = useMemo(
    () => campaigns.filter((c) => c.status === "scheduled").length,
    [campaigns]
  );

  const filteredCampaigns = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return campaigns.filter((c) => {
      const matchesStatus =
        statusFilter === "all" ||
        String(c.status || "").toLowerCase() === statusFilter;
      if (!matchesStatus) return false;
      if (!q) return true;
      return (
        String(c.templateName || "").toLowerCase().includes(q) ||
        String(c.id || "").toLowerCase().includes(q)
      );
    });
  }, [campaigns, searchQuery, statusFilter]);

  const handleCopyId = async (id) => {
    try {
      await navigator.clipboard.writeText(id);
      setCopiedId(id);
      if (copyTimerRef.current) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => setCopiedId(""), 1500);
    } catch {
      // Clipboard API unavailable in restricted contexts
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setActionError("");
    try {
      await api.deleteCampaign(deleteTarget.id);
      setDeleteTarget(null);
      await onRefresh?.();
    } catch (err) {
      setActionError(err.message || "Failed to delete campaign.");
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  };

  const renderProgress = (camp) => {
    const total = Number(camp.total) || 0;
    const settled = (Number(camp.delivered) || 0) + (Number(camp.failed) || 0);
    const pct = total > 0 ? Math.min(100, Math.round((settled / total) * 100)) : 0;
    return (
      <div className="col-progress">
        <div className="mini-progress-track">
          <div className="mini-progress-bar" style={{ width: `${pct}%` }} />
        </div>
        <span className="mini-pct">{pct}%</span>
      </div>
    );
  };

  return (
    <div className="campaigns-view-stack">
      <section className="summary-cards-3" aria-label="Broadcast Summary">
        <div className="metric-tile">
          <div className="metric-tile-header">
            <span className="metric-tile-label">Total Campaigns</span>
            <span className="metric-icon-bubble green" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M3 3v18h18" />
                <path d="m19 9-5 5-4-4-3 3" />
              </svg>
            </span>
          </div>
          <div className="metric-tile-body">
            <strong>{computedSummary.totalCampaigns}</strong>
            <span className="metric-tile-sub">
              {activeCount > 0 ? `${activeCount} active` : "Idle"}
              {scheduledCount > 0 ? ` · ${scheduledCount} scheduled` : ""}
            </span>
          </div>
        </div>

        <div className="metric-tile">
          <div className="metric-tile-header">
            <span className="metric-tile-label">Total Dispatched</span>
            <span className="metric-icon-bubble blue" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="m22 2-7 20-4-9-9-4Z" />
                <path d="M22 2 11 13" />
              </svg>
            </span>
          </div>
          <div className="metric-tile-body">
            <strong>{computedSummary.totalSent}</strong>
            <span className="metric-tile-sub">
              {computedSummary.totalDelivered} confirmed delivered
            </span>
          </div>
        </div>

        <div className="metric-tile">
          <div className="metric-tile-header">
            <span className="metric-tile-label">Delivery Rate</span>
            <span className="metric-icon-bubble emerald" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
                <polyline points="22 4 12 14.01 9 11.01" />
              </svg>
            </span>
          </div>
          <div className="metric-tile-body">
            <strong>
              {typeof computedSummary.deliveryRate === "number"
                ? `${computedSummary.deliveryRate}%`
                : "—"}
            </strong>
            <span className="metric-tile-sub">
              {computedSummary.totalDelivered} delivered · {computedSummary.totalFailed} failed
            </span>
          </div>
        </div>
      </section>

      <section className="glass-panel">
        <div className="glass-panel-header">
          <div className="panel-title-group">
            <h3>Broadcast History</h3>
            <p>
              Inspect live progress, manage paused schedules, or export recipient delivery reports.
            </p>
          </div>

          <div className="panel-controls">
            <div className="search-bar">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <circle cx="11" cy="11" r="8" />
                <path d="m21 21-4.3-4.3" />
              </svg>
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search template or ID..."
                aria-label="Search campaigns"
              />
              {searchQuery ? (
                <button
                  type="button"
                  className="clear-btn"
                  onClick={() => setSearchQuery("")}
                  aria-label="Clear search"
                >
                  ×
                </button>
              ) : null}
            </div>

            <button
              type="button"
              className="refresh-button"
              onClick={() => onRefresh?.()}
              disabled={loading}
            >
              {loading ? "Refreshing..." : "Refresh"}
            </button>
          </div>
        </div>

        <div className="filter-chips" role="tablist" aria-label="Filter campaigns by status">
          {FILTER_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              role="tab"
              aria-selected={statusFilter === opt.id}
              className={`filter-chip ${statusFilter === opt.id ? "active" : ""}`}
              onClick={() => setStatusFilter(opt.id)}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {error ? <div className="alert-banner error">{error}</div> : null}
        {actionError ? <div className="alert-banner error">{actionError}</div> : null}

        {loading && campaigns.length === 0 ? (
          <SkeletonRows rows={4} columns={6} />
        ) : campaigns.length === 0 ? (
          <EmptyState
            title="Launch your first WhatsApp campaign"
            description="Select an approved Meta template, upload or pick an audience, and track real-time delivery receipts."
            actionLabel="New Campaign"
            onAction={onCreateCampaign}
            secondaryLabel="Send a Test Message"
            onSecondaryAction={onSendTest}
          />
        ) : filteredCampaigns.length === 0 ? (
          <EmptyState
            title="No campaigns match these filters"
            description="Try clearing your search term or switching back to all statuses."
            actionLabel="Reset filters"
            onAction={() => {
              setSearchQuery("");
              setStatusFilter("all");
            }}
          />
        ) : (
          <>
            <div className="desktop-table-wrap">
              <div className="campaign-data-table" role="table" aria-label="Campaigns list">
                <div className="table-head" role="row">
                  <span role="columnheader">Campaign</span>
                  <span role="columnheader">Created</span>
                  <span role="columnheader">Audience</span>
                  <span role="columnheader">Progress</span>
                  <span role="columnheader">Status</span>
                  <span role="columnheader" style={{ textAlign: "right" }}>Actions</span>
                </div>

                {filteredCampaigns.map((camp) => (
                  <div key={camp.id} className="table-row" role="row">
                    <div className="template-primary">
                      <span className="template-name">{camp.templateName}</span>
                      <div className="id-copy-group">
                        <span className="mono-id">{truncateId(camp.id, 8)}</span>
                        <button
                          type="button"
                          className="icon-copy-btn"
                          onClick={() => handleCopyId(camp.id)}
                          title="Copy Campaign ID"
                          aria-label={`Copy ID for ${camp.templateName}`}
                        >
                          {copiedId === camp.id ? (
                            <span className="copied-tag">Copied</span>
                          ) : (
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                              <rect x="9" y="9" width="13" height="13" rx="2" />
                              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                            </svg>
                          )}
                        </button>
                      </div>
                      {camp.status === "scheduled" && camp.scheduledAt ? (
                        <span className="field-helper">
                          Runs {formatDate(camp.scheduledAt)}
                        </span>
                      ) : null}
                    </div>

                    <div className="created-text">{formatDate(camp.createdAt)}</div>

                    <div>
                      <span className="count-pill neutral">{camp.total || 0}</span>
                      {camp.failed > 0 ? (
                        <span className="field-helper" style={{ marginLeft: "0.4rem" }}>
                          ({camp.failed} fail)
                        </span>
                      ) : null}
                    </div>

                    <div>{renderProgress(camp)}</div>

                    <div>
                      <StatusBadge status={camp.status} />
                    </div>

                    <div className="row-actions-group">
                      <button
                        type="button"
                        className="view-telemetry-btn"
                        onClick={() => onOpenMonitor?.(camp.id)}
                      >
                        Monitor
                      </button>
                      <button
                        type="button"
                        className="icon-delete-btn"
                        disabled={camp.status === "processing"}
                        title={
                          camp.status === "processing"
                            ? "Pause or cancel active campaign before deleting"
                            : "Delete campaign"
                        }
                        aria-label={`Delete campaign ${camp.templateName}`}
                        onClick={() => {
                          setActionError("");
                          setDeleteTarget(camp);
                        }}
                      >
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <polyline points="3 6 5 6 21 6" />
                          <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                        </svg>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="mobile-card-list">
              {filteredCampaigns.map((camp) => (
                <div key={camp.id} className="mobile-data-card">
                  <div className="mobile-card-top">
                    <div>
                      <strong className="template-name">{camp.templateName}</strong>
                      <div className="field-helper">{formatDate(camp.createdAt)}</div>
                    </div>
                    <StatusBadge status={camp.status} />
                  </div>

                  <div className="mobile-card-stats">
                    <span>Total: {camp.total || 0}</span>
                    <span>Sent: {camp.sent || 0}</span>
                    <span>Delivered: {camp.delivered || 0}</span>
                    <span>
                      Rate: {formatDeliveryRate(camp.delivered, camp.failed)}
                    </span>
                  </div>

                  <div className="mobile-card-actions">
                    <button
                      type="button"
                      className="view-telemetry-btn"
                      onClick={() => onOpenMonitor?.(camp.id)}
                    >
                      Open Monitor
                    </button>
                    <button
                      type="button"
                      className="icon-delete-btn"
                      disabled={camp.status === "processing"}
                      onClick={() => {
                        setActionError("");
                        setDeleteTarget(camp);
                      }}
                      aria-label={`Delete campaign ${camp.templateName}`}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </section>

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Delete Campaign?"
        description={
          deleteTarget
            ? `This permanently deletes "${deleteTarget.templateName}" (${truncateId(
                deleteTarget.id,
                8
              )}, ${deleteTarget.total || 0} recipient records) from local history and syncs deletion tombstones to Google Sheets.`
            : ""
        }
        confirmLabel="Delete Campaign"
        variant="danger"
        loading={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={handleConfirmDelete}
      />
    </div>
  );
}
