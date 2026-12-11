import React, { useEffect, useState } from "react";
import { isValidHttpsUrl } from "../utils/templateHelpers.js";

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

function renderButtonIcon(type) {
  switch (type) {
    case "URL":
      return (
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
          <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
          <polyline points="15 3 21 3 21 9" />
          <line x1="10" y1="14" x2="21" y2="3" />
        </svg>
      );
    case "PHONE_NUMBER":
      return (
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
          <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z" />
        </svg>
      );
    case "COPY_CODE":
      return (
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
          <rect x="9" y="9" width="13" height="13" rx="2" />
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
        </svg>
      );
    default:
      return (
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
          <polyline points="9 14 4 9 9 4" />
          <path d="M20 20v-7a4 4 0 0 0-4-4H4" />
        </svg>
      );
  }
}

function renderMediaIcon(format) {
  if (format === "IMAGE") {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <rect x="3" y="3" width="18" height="18" rx="2" />
        <circle cx="8.5" cy="8.5" r="1.5" />
        <path d="m21 15-5-5L5 21" />
      </svg>
    );
  }
  if (format === "VIDEO") {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <polygon points="23 7 16 12 23 17 23 7" />
        <rect x="1" y="5" width="15" height="14" rx="2" />
      </svg>
    );
  }
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
    </svg>
  );
}

function resolveButtonDisplay(btn, buttonConfig) {
  if (!btn?.hasDynamicParam) return null;
  const match = Array.isArray(buttonConfig)
    ? buttonConfig.find((item) => Number(item?.index) === Number(btn.index))
    : null;
  const liveSuffix = match?.text?.trim() || "";
  if (liveSuffix) {
    return btn.url
      ? btn.url.replace(/\{\{\s*[^}]+\s*\}\}/g, () => liveSuffix)
      : liveSuffix;
  }

  const exampleVal = btn.example ? String(btn.example).trim() : "";
  if (!exampleVal) return "Dynamic URL suffix needed";
  if (/^https?:\/\//i.test(exampleVal)) {
    return exampleVal;
  }
  return btn.url
    ? btn.url.replace(/\{\{\s*[^}]+\s*\}\}/g, () => exampleVal)
    : exampleVal;
}

export default function WhatsAppTemplatePreview({
  template,
  recipientPhone,
  paramValues,
  headerConfig = null,
  buttonConfig = null,
  previewMode = "example",
  hasCsvRow = false,
  liveRowLabel = "Your CSV Row 1",
  onPreviewModeChange,
  emptyTitle = "Select a template to preview",
  emptyDescription = "Choose an approved Meta template to inspect its WhatsApp layout and required parameters."
}) {
  const [imgErrorUrl, setImgErrorUrl] = useState("");

  const schema = template?.schema || null;
  const header = schema?.header || null;
  const body = schema?.body || null;
  const footer = schema?.footer || null;
  const buttons = Array.isArray(schema?.buttons) ? schema.buttons : [];

  const mediaUrl = headerConfig?.mediaLink?.trim() || "";
  const hasValidMediaUrl = isValidHttpsUrl(mediaUrl);

  useEffect(() => {
    setImgErrorUrl("");
  }, [mediaUrl, template?.name]);

  const timeString = new Date().toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit"
  });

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
              {liveRowLabel}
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
        <div className="phone-notch" aria-hidden="true">
          <div className="camera-lens" />
          <div className="speaker-earpiece" />
        </div>

        <div className="wa-chat-header">
          <div className="wa-user-avatar" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
              <circle cx="12" cy="7" r="4" />
            </svg>
          </div>
          <div className="wa-user-info">
            <strong className="wa-user-name">
              {recipientPhone || "+91 90000 00000"}
            </strong>
            <span className="wa-user-status">WhatsApp Business</span>
          </div>
          <div className="wa-header-actions" aria-hidden="true">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <polygon points="23 7 16 12 23 17 23 7" />
              <rect x="1" y="5" width="15" height="14" rx="2" />
            </svg>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z" />
            </svg>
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

                {header && header.format !== "NONE" && (
                  <div className="wa-header-block">
                    {header.format === "TEXT" ? (
                      <strong className="wa-header-text">
                        {(() => {
                          const headerTextValue = headerConfig?.text?.trim() || "";
                          return renderInterpolatedText(
                            header.text,
                            header.params,
                            headerTextValue ? [headerTextValue] : null,
                            headerTextValue ? "live" : previewMode
                          );
                        })()}
                      </strong>
                    ) : header.format === "IMAGE" &&
                      hasValidMediaUrl &&
                      imgErrorUrl !== mediaUrl ? (
                      <img
                        className="wa-header-img"
                        src={mediaUrl}
                        alt="Template media header preview"
                        onError={() => setImgErrorUrl(mediaUrl)}
                      />
                    ) : (
                      <div className="wa-media-placeholder">
                        <span className="wa-media-icon" aria-hidden="true">
                          {renderMediaIcon(header.format)}
                        </span>
                        <div className="wa-media-meta">
                          <span className="wa-media-badge">
                            {header.format} HEADER
                          </span>
                          <span className="wa-media-note">
                            {hasValidMediaUrl
                              ? header.format === "DOCUMENT" && headerConfig?.filename
                                ? headerConfig.filename
                                : new URL(mediaUrl).hostname
                              : "HTTPS Media Attachment"}
                          </span>
                        </div>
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
                  <span className="wa-timestamp">{timeString}</span>
                  <span className="wa-checkmarks" aria-label="Delivered checkmarks">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3">
                      <path d="M18 6 7 17l-5-5" />
                      <path d="m22 10-7.5 7.5L13 16" />
                    </svg>
                  </span>
                </div>
              </div>

              {buttons.length > 0 && (
                <div className="wa-buttons-stack">
                  {buttons.map((btn) => {
                    const resolvedUrl = resolveButtonDisplay(btn, buttonConfig);
                    return (
                      <div key={btn.index} className="wa-template-button">
                        <span className="wa-btn-icon" aria-hidden="true">
                          {renderButtonIcon(btn.type)}
                        </span>
                        <span className="wa-btn-label">{btn.text || btn.type}</span>
                        {resolvedUrl ? (
                          <span className="wa-btn-dyn-tag" title={resolvedUrl}>
                            {resolvedUrl}
                          </span>
                        ) : null}
                      </div>
                    );
                  })}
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
