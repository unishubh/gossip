import React, { useRef, useState } from "react";
import { api, setAuthToken } from "../api/client";
import { useModalFocusTrap } from "../utils/useModalFocusTrap";

export default function AuthGateModal({ open, onAuthenticated }) {
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const modalRef = useRef(null);
  const passwordInputRef = useRef(null);

  useModalFocusTrap(open, {
    containerRef: modalRef,
    initialFocusRef: passwordInputRef,
    onClose: null,
    disabled: true
  });

  if (!open) return null;

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (!password) {
      setError("Please enter the workspace password.");
      return;
    }

    setSubmitting(true);
    setError("");
    try {
      const response = await api.login(password);
      if (response?.token) {
        setAuthToken(response.token);
      }
      setPassword("");
      onAuthenticated?.();
    } catch (err) {
      setError(err.message || "Incorrect password. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop auth-backdrop" role="presentation">
      <div
        ref={modalRef}
        className="modal-card auth-modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-modal-title"
      >
        <div className="auth-modal-badge">Workspace Protected</div>
        <h3 id="auth-modal-title">Sign in to Gossip Studio</h3>
        <p className="modal-subtitle">
          Enter your workspace password to access campaigns and templates. Any in-progress draft in this tab will remain preserved.
        </p>

        <form className="modal-form" onSubmit={handleSubmit}>
          <div className="input-group">
            <label htmlFor="workspace-password">Workspace Password</label>
            <input
              ref={passwordInputRef}
              id="workspace-password"
              type="password"
              className="text-input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter workspace password"
              autoFocus
            />
          </div>

          {error ? <div className="alert-banner error">{error}</div> : null}

          <div className="modal-actions">
            <button
              type="submit"
              className="btn-primary full-width"
              disabled={submitting}
            >
              {submitting ? "Unlocking..." : "Unlock Studio"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
