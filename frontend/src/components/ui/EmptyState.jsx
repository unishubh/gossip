import React from "react";

export default function EmptyState({
  title,
  description,
  actionLabel,
  onAction,
  secondaryLabel,
  onSecondaryAction,
  icon
}) {
  return (
    <div className="empty-state">
      <div className="empty-graphic" aria-hidden="true">
        {icon || (
          <svg
            width="28"
            height="28"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
          >
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
          </svg>
        )}
      </div>
      <h4>{title}</h4>
      {description ? <p>{description}</p> : null}
      {(actionLabel || secondaryLabel) && (
        <div className="empty-actions">
          {actionLabel && onAction ? (
            <button
              type="button"
              className="primary-action-btn"
              onClick={onAction}
            >
              {actionLabel}
            </button>
          ) : null}
          {secondaryLabel && onSecondaryAction ? (
            <button
              type="button"
              className="btn-secondary"
              onClick={onSecondaryAction}
            >
              {secondaryLabel}
            </button>
          ) : null}
        </div>
      )}
    </div>
  );
}
