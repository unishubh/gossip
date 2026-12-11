import React, { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { useModalFocusTrap } from "../utils/useModalFocusTrap";

export default function SettingsModal({ open, settings, onClose, onSaved }) {
  const [defaultTestPhone, setDefaultTestPhone] = useState("");
  const [defaultCountryCode, setDefaultCountryCode] = useState("91");
  const [messageDelayMs, setMessageDelayMs] = useState(2000);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const modalRef = useRef(null);
  const countryInputRef = useRef(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setDefaultTestPhone(settings?.defaultTestPhone || "");
      setDefaultCountryCode(settings?.defaultCountryCode || "91");
      setMessageDelayMs(settings?.messageDelayMs ?? 2000);
      setError("");
    }
    wasOpenRef.current = open;
  }, [open, settings]);

  useModalFocusTrap(open, {
    containerRef: modalRef,
    initialFocusRef: countryInputRef,
    onClose,
    disabled: saving
  });

  if (!open) return null;

  const handleSubmit = async (event) => {
    event.preventDefault();
    setError("");

    const cleanCountry = String(defaultCountryCode || "").replace(/\D/g, "");
    if (!cleanCountry || cleanCountry.length > 4) {
      setError("Country code must be 1 to 4 digits (e.g. 91 or 1).");
      return;
    }

    const delayNum = Number(messageDelayMs);
    if (!Number.isFinite(delayNum) || delayNum < 250 || delayNum > 60000) {
      setError("Message delay must be between 250 ms and 60,000 ms.");
      return;
    }

    setSaving(true);
    try {
      const response = await api.updateSettings({
        defaultTestPhone: defaultTestPhone.trim(),
        defaultCountryCode: cleanCountry,
        messageDelayMs: Math.round(delayNum)
      });
      onSaved?.(response.data);
      onClose?.();
    } catch (err) {
      setError(err.message || "Failed to save workspace settings.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving) {
          onClose?.();
        }
      }}
    >
      <div
        ref={modalRef}
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-modal-title"
      >
        <div className="modal-header">
          <div>
            <h3 id="settings-modal-title">Workspace Settings</h3>
            <p className="modal-subtitle">
              Defaults apply immediately to CSV imports, test sends, and queue pacing.
            </p>
          </div>
          <button
            type="button"
            className="modal-close-btn"
            onClick={onClose}
            disabled={saving}
            aria-label="Close settings modal"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </div>

        <form className="modal-form" onSubmit={handleSubmit}>
          <div className="input-group">
            <label htmlFor="settings-country-code">Default Country Code</label>
            <input
              ref={countryInputRef}
              id="settings-country-code"
              type="text"
              className="text-input"
              value={defaultCountryCode}
              onChange={(e) => setDefaultCountryCode(e.target.value)}
              placeholder="91"
              maxLength={5}
            />
            <span className="field-helper">
              Prepended automatically to 10-digit phone numbers missing a country code.
            </span>
          </div>

          <div className="input-group">
            <label htmlFor="settings-test-phone">Default Test Recipient Phone</label>
            <input
              id="settings-test-phone"
              type="text"
              className="text-input"
              value={defaultTestPhone}
              onChange={(e) => setDefaultTestPhone(e.target.value)}
              placeholder="e.g. 9876543210 or 919876543210"
            />
            <span className="field-helper">
              Pre-filled automatically when opening Send Test.
            </span>
          </div>

          <div className="input-group">
            <label htmlFor="settings-delay-ms">Queue Delay Between Messages (ms)</label>
            <input
              id="settings-delay-ms"
              type="number"
              min={250}
              max={60000}
              step={250}
              className="text-input"
              value={messageDelayMs}
              onChange={(e) => setMessageDelayMs(e.target.value)}
            />
            <span className="field-helper">
              Allowed range: 250 ms – 60,000 ms (2000 ms recommended).
            </span>
          </div>

          {error ? <div className="alert-banner error">{error}</div> : null}

          <div className="modal-actions">
            <button
              type="button"
              className="btn-secondary"
              onClick={onClose}
              disabled={saving}
            >
              Cancel
            </button>
            <button type="submit" className="btn-primary" disabled={saving}>
              {saving ? "Saving..." : "Save Settings"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
