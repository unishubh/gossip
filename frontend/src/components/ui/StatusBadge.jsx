import React from "react";

const STATUS_META = {
  processing: { label: "Processing", tone: "warm" },
  scheduled: { label: "Scheduled", tone: "info" },
  paused: { label: "Paused", tone: "neutral" },
  interrupted: { label: "Interrupted", tone: "bad" },
  cancelled: { label: "Cancelled", tone: "neutral" },
  completed: { label: "Completed", tone: "good" },
  queued: { label: "Queued", tone: "neutral" },
  sent: { label: "Sent", tone: "info" },
  delivered: { label: "Delivered", tone: "good" },
  read: { label: "Read", tone: "good" },
  failed: { label: "Failed", tone: "bad" },
  invalid: { label: "Invalid", tone: "bad" }
};

export function getStatusTone(status) {
  const key = String(status || "").toLowerCase();
  return STATUS_META[key]?.tone || "neutral";
}

export default function StatusBadge({ status }) {
  const key = String(status || "").toLowerCase();
  const meta = STATUS_META[key] || { label: status || "Unknown", tone: "neutral" };

  return (
    <span className={`status-badge ${meta.tone}`}>
      <span className="status-badge-dot" aria-hidden="true" />
      <span>{meta.label}</span>
    </span>
  );
}
