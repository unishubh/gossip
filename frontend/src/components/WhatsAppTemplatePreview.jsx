function renderInterpolatedText(text, params, values, mode) {
  if (!text) return null;

  const paramMap = new Map(
    (params || []).map((param) => [String(param.key), param])
  );
  const parts = String(text).split(/(\{\{\s*[^}]+\s*\}\})/g);

  return parts.map((part, idx) => {
    const match = part.match(/^\{\{\s*([^}]+?)\s*\}\}$/);
    if (!match) {
      return <span key={idx}>{part}</span>;
    }

    const token = match[1].trim();
    const metaParam = paramMap.get(token);
    const liveValue =
      metaParam && Array.isArray(values)
        ? String(values[metaParam.index] ?? "").trim()
        : "";
    const exampleValue = metaParam?.example ? String(metaParam.example).trim() : "";

    if (mode !== "example" && liveValue) {
      return (
        <span
          key={idx}
          className="wa-param-highlight live"
          title={`{{${token}}}: live value`}
        >
          {liveValue}
        </span>
      );
    }

    if (mode === "example" && exampleValue) {
      return (
        <span
          key={idx}
          className="wa-param-highlight example"
          title={`{{${token}}}: Meta example`}
        >
          {exampleValue}
        </span>
      );
    }

    if (mode !== "example" && exampleValue && !Array.isArray(values)) {
      return (
        <span
          key={idx}
          className="wa-param-highlight example"
          title={`{{${token}}}: Meta example`}
        >
          {exampleValue}
        </span>
      );
    }

    return (
      <span key={idx} className="wa-param-highlight raw">
        {`{{${token}}}`}
      </span>
    );
  });
}

function getButtonIcon(type) {
  switch (type) {
    case "URL":
      return "↗";
    case "PHONE_NUMBER":
      return "📞";
    case "COPY_CODE":
      return "⧉";
    default:
      return "↩";
  }
}

export default function WhatsAppTemplatePreview({
  template,
  recipientPhone,
  paramValues,
  previewMode = "example",
  hasCsvRow = false,
  onPreviewModeChange,
  emptyTitle = "Select a template to preview",
  emptyDescription = "Choose an approved Meta template to inspect its WhatsApp layout and required CSV columns."
}) {
  const schema = template?.schema || null;
  const header = schema?.header || null;
  const body = schema?.body || null;
  const footer = schema?.footer || null;
  const buttons = Array.isArray(schema?.buttons) ? schema.buttons : [];

  return (
    <div className="wa-preview-wrapper">
      {template && hasCsvRow && onPreviewModeChange && (
        <div className="wa-preview-mode-bar">
          <span className="wa-preview-mode-label">Preview Data:</span>
          <div className="wa-mode-pills">
            <button
              type="button"
              className={`wa-mode-pill ${previewMode === "csv" ? "active" : ""}`}
              onClick={() => onPreviewModeChange("csv")}
            >
              Your CSV Row 1
            </button>
            <button
              type="button"
              className={`wa-mode-pill ${previewMode === "example" ? "active" : ""}`}
              onClick={() => onPreviewModeChange("example")}
            >
              Meta Example
            </button>
          </div>
        </div>
      )}

      <div className={`phone-device-mockup ${!template ? "is-empty" : ""}`}>
        <div className="phone-notch">
          <div className="camera-lens" />
          <div className="speaker-earpiece" />
        </div>

        <div className="wa-chat-header">
          <div className="wa-user-avatar">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
              <circle cx="12" cy="7" r="4" />
            </svg>
          </div>
          <div className="wa-user-info">
            <strong className="wa-user-name">
              {recipientPhone || "+91 95801 74041"}
            </strong>
            <span className="wa-user-status">Official Business Account</span>
          </div>
          <div className="wa-header-actions">
            <span className="wa-icon">📹</span>
            <span className="wa-icon">📞</span>
            <span className="wa-icon">⋮</span>
          </div>
        </div>

        <div className="wa-chat-canvas">
          <div className="wa-date-pill">TODAY</div>

          {!template ? (
            <div className="wa-empty-preview">
              <strong>{emptyTitle}</strong>
              <p>{emptyDescription}</p>
            </div>
          ) : (
            <div className="wa-message-stack">
              <div className="wa-message-bubble">
                <div className="wa-template-tag">
                  <span>
                    {template.name} ({template.language})
                  </span>
                  {template.category && (
                    <span className="wa-category-chip">{template.category}</span>
                  )}
                </div>

                {header && (
                  <div className="wa-header-block">
                    {header.format === "TEXT" ? (
                      <strong className="wa-header-text">
                        {renderInterpolatedText(
                          header.text,
                          header.params,
                          null,
                          "example"
                        )}
                      </strong>
                    ) : (
                      <div className="wa-media-placeholder">
                        <span className="wa-media-badge">{header.format} HEADER</span>
                        <span className="wa-media-note">Media Attachment</span>
                      </div>
                    )}
                  </div>
                )}

                <div className="wa-message-text">
                  <p className="wa-body-pre">
                    {body?.text
                      ? renderInterpolatedText(
                          body.text,
                          body.params,
                          paramValues,
                          previewMode
                        )
                      : "(No body text in this template)"}
                  </p>
                </div>

                {footer?.text && (
                  <div className="wa-footer-caption">{footer.text}</div>
                )}

                <div className="wa-message-footer">
                  <span className="wa-timestamp">
                    {new Date().toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit"
                    })}
                  </span>
                  <span className="wa-checkmarks">✓✓</span>
                </div>
              </div>

              {buttons.length > 0 && (
                <div className="wa-buttons-stack">
                  {buttons.map((btn) => (
                    <div key={btn.index} className="wa-template-button">
                      <span className="wa-btn-icon">{getButtonIcon(btn.type)}</span>
                      <span className="wa-btn-label">{btn.text || btn.type}</span>
                      {btn.hasDynamicParam && (
                        <span className="wa-btn-dyn-tag">Dynamic URL</span>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="phone-bottom-bar" />
      </div>
    </div>
  );
}
