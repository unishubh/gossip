import React, { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api/client";
import {
  formatDate,
  normalizePhonePreview
} from "../../utils/formatters";
import {
  extractTemplateSchema,
  validateHeaderConfigClient
} from "../../utils/templateHelpers";
import WhatsAppTemplatePreview from "../WhatsAppTemplatePreview";

function makeTemplateKey(name, language) {
  return `${name || ""}::${language || "en_US"}`;
}

export default function SendTestView({
  templates = [],
  templatesLoading = false,
  templatesError = "",
  onRefreshTemplates,
  settings,
  draft,
  onBackToCampaign
}) {
  const copyTimerRef = useRef(null);
  const syncedOnEnterRef = useRef(false);
  const phoneTouchedRef = useRef(false);

  const [messageType, setMessageType] = useState("template");
  const [phoneInput, setPhoneInput] = useState(settings?.defaultTestPhone || "");
  const [textBody, setTextBody] = useState("");

  const [selectedName, setSelectedName] = useState(draft?.templateName || "");
  const [selectedLang, setSelectedLang] = useState(draft?.languageCode || "en_US");
  const [paramValues, setParamValues] = useState([]);
  const [headerConfig, setHeaderConfig] = useState(draft?.headerConfig || null);
  const [buttonConfig, setButtonConfig] = useState(draft?.buttonConfig || null);

  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState("");
  const [receipt, setReceipt] = useState(null);
  const [copiedWamid, setCopiedWamid] = useState(false);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  // Pre-fill default test phone if settings load after mount and user hasn't edited input
  useEffect(() => {
    if (!phoneTouchedRef.current && settings?.defaultTestPhone) {
      setPhoneInput(settings.defaultTestPhone);
    }
  }, [settings?.defaultTestPhone]);

  // Sync draft template/header/button when entering from NewCampaignView ("Send Test First")
  useEffect(() => {
    if (syncedOnEnterRef.current) return;
    if (draft?.returnToCreateFromTest && draft?.templateName) {
      syncedOnEnterRef.current = true;
      setMessageType("template");
      setSelectedName(draft.templateName);
      setSelectedLang(draft.languageCode || "en_US");
      setHeaderConfig(draft.headerConfig || null);
      setButtonConfig(draft.buttonConfig || null);
      const firstRowParams = draft.csvPreview?.firstRow?.params;
      if (Array.isArray(firstRowParams) && firstRowParams.length > 0) {
        setParamValues(firstRowParams.map((val) => String(val ?? "")));
      }
    } else if (!selectedName && templates.length > 0) {
      syncedOnEnterRef.current = true;
      setSelectedName(templates[0].name);
      setSelectedLang(templates[0].language || "en_US");
    }
  }, [draft, templates, selectedName]);

  const selectedTemplate = useMemo(() => {
    if (!templates.length) return null;
    return (
      templates.find(
        (t) =>
          t.name === selectedName &&
          (t.language || "en_US") === (selectedLang || "en_US")
      ) ||
      templates.find((t) => t.name === selectedName) ||
      templates[0]
    );
  }, [templates, selectedName, selectedLang]);

  const schema = useMemo(
    () => extractTemplateSchema(selectedTemplate),
    [selectedTemplate]
  );

  // Resize parameter array when template param count changes
  useEffect(() => {
    if (!selectedTemplate) {
      setParamValues([]);
      return;
    }
    setParamValues((prev) =>
      Array.from({ length: schema.paramCount }, (_, idx) => prev[idx] ?? "")
    );
  }, [selectedTemplate, schema.paramCount]);

  const normalizedPhone = useMemo(
    () => normalizePhonePreview(phoneInput, settings?.defaultCountryCode || "91"),
    [phoneInput, settings?.defaultCountryCode]
  );

  const handleSelectTemplate = (compositeKey) => {
    const [name, lang] = compositeKey.split("::");
    const chosen =
      templates.find(
        (t) => t.name === name && (t.language || "en_US") === (lang || "en_US")
      ) || templates.find((t) => t.name === name);
    setSelectedName(chosen?.name || name);
    setSelectedLang(chosen?.language || "en_US");
    setHeaderConfig(null);
    setButtonConfig(null);
    setParamValues([]);
    setSendError("");
    setReceipt(null);
  };

  const handleFillMetaExamples = () => {
    setParamValues(
      Array.from({ length: schema.paramCount }, (_, idx) => schema.exampleParams[idx] || "")
    );
    if (schema.header.format === "TEXT" && schema.header.hasDynamicParam) {
      const exampleHeaderText = schema.header.example || "";
      if (exampleHeaderText) {
        setHeaderConfig({
          format: "TEXT",
          ...(schema.header.paramKey ? { paramKey: schema.header.paramKey } : {}),
          text: exampleHeaderText
        });
      }
    }
    if (schema.dynamicButtons.length > 0) {
      setButtonConfig(
        schema.dynamicButtons.map((btn) => ({
          index: btn.index,
          subType: "url",
          text:
            btn.example && !/^https?:\/\//i.test(btn.example)
              ? btn.example
              : "test-123"
        }))
      );
    }
  };

  const handleHeaderStateChange = (patch) => {
    const fmt = schema.header.format;
    setHeaderConfig((prev) => ({
      ...(prev || {}),
      format: fmt,
      ...(schema.header.paramKey ? { paramKey: schema.header.paramKey } : {}),
      ...patch
    }));
  };

  const handleButtonValueChange = (btnIndex, value) => {
    setButtonConfig((prev) => {
      const list = Array.isArray(prev) ? [...prev] : [];
      const idx = list.findIndex((b) => Number(b.index) === Number(btnIndex));
      const nextItem = { index: btnIndex, subType: "url", text: value };
      if (idx >= 0) list[idx] = nextItem;
      else list.push(nextItem);
      return list;
    });
  };

  const handleCopyWamid = async (wamid) => {
    if (!wamid) return;
    try {
      await navigator.clipboard.writeText(wamid);
      setCopiedWamid(true);
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedWamid(false), 1500);
    } catch {
      // Ignore clipboard unavailability
    }
  };

  const needsHeaderOrButtonInputs =
    messageType === "template" &&
    selectedTemplate &&
    (["IMAGE", "VIDEO", "DOCUMENT"].includes(schema.header.format) ||
      (schema.header.format === "TEXT" && schema.header.hasDynamicParam) ||
      schema.dynamicButtons.length > 0);

  const handleSendTest = async (event) => {
    event.preventDefault();
    setSendError("");
    setReceipt(null);

    if (
      !normalizedPhone ||
      normalizedPhone.length < 10 ||
      normalizedPhone.length > 15
    ) {
      setSendError(
        "Please enter a valid recipient phone number (10 to 15 digits)."
      );
      return;
    }

    if (messageType === "text") {
      if (!textBody.trim()) {
        setSendError("Please enter a text message body.");
        return;
      }

      setSending(true);
      try {
        const res = await api.sendTest({
          type: "text",
          to: normalizedPhone,
          text: { body: textBody.trim() }
        });
        const wamid =
          res?.data?.data?.messages?.[0]?.id || res?.data?.messages?.[0]?.id || "";
        setReceipt({
          phone: normalizedPhone,
          wamid,
          messageId: wamid || "Accepted by Meta (no ID returned)",
          templateName: "Plain Text",
          languageCode: "—",
          sentAt: new Date().toISOString(),
          raw: res?.data || res
        });
      } catch (err) {
        setSendError(err.message || "Failed to send test message.");
      } finally {
        setSending(false);
      }
      return;
    }

    if (!selectedTemplate) {
      setSendError("Please select an approved Meta template.");
      return;
    }

    if (schema.unsupportedReasons.length > 0) {
      setSendError(
        `Unsupported template feature(s): ${schema.unsupportedReasons.join(", ")}`
      );
      return;
    }

    const headerErr = validateHeaderConfigClient(
      schema.header,
      headerConfig,
      schema.parameterFormat
    );
    if (headerErr) {
      setSendError(headerErr);
      return;
    }

    for (const btn of schema.dynamicButtons) {
      const match = Array.isArray(buttonConfig)
        ? buttonConfig.find((b) => Number(b.index) === Number(btn.index))
        : null;
      if (!match?.text?.trim()) {
        setSendError(
          `Please enter the dynamic URL parameter for button "${btn.text || btn.index}".`
        );
        return;
      }
    }

    const emptyParamIdx = paramValues.findIndex((val) => !String(val ?? "").trim());
    if (emptyParamIdx >= 0) {
      const label =
        schema.parameterFormat === "NAMED" && schema.paramNames[emptyParamIdx]
          ? schema.paramNames[emptyParamIdx]
          : `param${emptyParamIdx + 1}`;
      setSendError(
        `Please enter a value for "${label}" (or click "Fill Meta Examples").`
      );
      return;
    }

    setSending(true);
    try {
      const normalizedHeaderConfig = headerConfig
        ? {
            ...headerConfig,
            ...(String(headerConfig.format || "").toUpperCase() === "TEXT"
              ? { textParam: headerConfig.textParam ?? headerConfig.text }
              : {})
          }
        : null;

      const payload = {
        type: "template",
        to: normalizedPhone,
        templateName: selectedTemplate.name,
        languageCode: selectedTemplate.language || "en_US",
        parameterFormat: schema.parameterFormat,
        paramNames: schema.paramNames,
        params: paramValues.map((v) => String(v ?? "")),
        ...(normalizedHeaderConfig ? { headerConfig: normalizedHeaderConfig } : {}),
        ...(Array.isArray(buttonConfig) && buttonConfig.length > 0
          ? { buttonConfig }
          : {})
      };

      const res = await api.sendTest(payload);
      const wamid =
        res?.data?.data?.messages?.[0]?.id || res?.data?.messages?.[0]?.id || "";

      setReceipt({
        phone: normalizedPhone,
        wamid,
        messageId: wamid || "Accepted by Meta (no ID returned)",
        templateName: selectedTemplate.name,
        languageCode: selectedTemplate.language || "en_US",
        sentAt: new Date().toISOString(),
        raw: res?.data || res
      });
    } catch (err) {
      setSendError(err.message || "Failed to send template test.");
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="campaigns-view-stack">
      {draft?.returnToCreateFromTest ? (
        <div className="back-draft-banner">
          <span>
            Testing template{" "}
            <strong>{draft.templateName || "draft"}</strong> before launching your
            campaign. Your uploaded CSV or audience selection is preserved.
          </span>
          <button
            type="button"
            className="btn-secondary"
            onClick={onBackToCampaign}
          >
            ← Back to Campaign
          </button>
        </div>
      ) : null}

      <div className="two-column-layout">
        <form className="glass-panel test-form" onSubmit={handleSendTest}>
          <div className="label-row">
            <div className="form-panel-header">
              <h3>Single Device Test</h3>
              <p>Verify template rendering and Meta delivery before broadcasting.</p>
            </div>

            <div className="segmented-toggle" role="tablist" aria-label="Test message mode">
              <button
                type="button"
                role="tab"
                aria-selected={messageType === "template"}
                className={`segmented-btn ${messageType === "template" ? "active" : ""}`}
                onClick={() => {
                  setMessageType("template");
                  setSendError("");
                  setReceipt(null);
                }}
              >
                Template
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={messageType === "text"}
                className={`segmented-btn ${messageType === "text" ? "active" : ""}`}
                onClick={() => {
                  setMessageType("text");
                  setSendError("");
                  setReceipt(null);
                }}
              >
                Plain Text
              </button>
            </div>
          </div>

          <div className="input-group">
            <label htmlFor="test-recipient-phone">
              Recipient WhatsApp Phone <span className="label-req">*</span>
            </label>
            <input
              id="test-recipient-phone"
              type="text"
              className="text-input"
              value={phoneInput}
              onChange={(e) => {
                phoneTouchedRef.current = true;
                setPhoneInput(e.target.value);
              }}
              placeholder={`e.g. 9876543210 (defaults to +${settings?.defaultCountryCode || "91"})`}
            />
            {normalizedPhone ? (
              <span className="field-helper mono-id">
                Will deliver to +{normalizedPhone}
              </span>
            ) : null}
          </div>

          {messageType === "text" ? (
            <div className="input-group">
              <label htmlFor="test-plain-body">
                Message Text <span className="label-req">*</span>
              </label>
              <textarea
                id="test-plain-body"
                className="text-input"
                rows={4}
                maxLength={4096}
                value={textBody}
                onChange={(e) => setTextBody(e.target.value)}
                placeholder="Type plain text message (requires 24h customer care window)."
              />
            </div>
          ) : (
            <>
              {templatesError ? (
                <div className="alert-banner error">{templatesError}</div>
              ) : null}

              {!templatesLoading && templates.length === 0 ? (
                <div className="csv-validation-banner warning">
                  No approved templates available.{" "}
                  <button
                    type="button"
                    className="inline-refresh-btn"
                    onClick={onRefreshTemplates}
                  >
                    Refresh Templates
                  </button>
                </div>
              ) : (
                <>
                  <div className="input-grid">
                    <div className="input-group">
                      <div className="label-row">
                        <label htmlFor="test-template-select">
                          Approved Template <span className="label-req">*</span>
                        </label>
                        <button
                          type="button"
                          className="inline-refresh-btn"
                          onClick={onRefreshTemplates}
                          disabled={templatesLoading}
                        >
                          {templatesLoading ? "Syncing..." : "Refresh"}
                        </button>
                      </div>

                      <select
                        id="test-template-select"
                        className="select-input"
                        value={
                          selectedTemplate
                            ? makeTemplateKey(
                                selectedTemplate.name,
                                selectedTemplate.language
                              )
                            : ""
                        }
                        onChange={(e) => handleSelectTemplate(e.target.value)}
                        disabled={templatesLoading}
                      >
                        {templates.map((tpl) => {
                          const key = makeTemplateKey(tpl.name, tpl.language);
                          return (
                            <option key={key} value={key}>
                              {tpl.name} · {tpl.language}
                            </option>
                          );
                        })}
                      </select>
                    </div>

                    <div className="input-group">
                      <label>Language Code (Locked)</label>
                      <div className="locked-pill-field">
                        <span className="mono-id">
                          {selectedTemplate?.language || "en_US"}
                        </span>
                        <span className="field-helper">{schema.parameterFormat}</span>
                      </div>
                    </div>
                  </div>

                  {schema.unsupportedReasons.length > 0 ? (
                    <div className="alert-banner error">
                      Unsupported template feature(s):{" "}
                      {schema.unsupportedReasons.join(", ")}.
                    </div>
                  ) : null}

                  {needsHeaderOrButtonInputs && (
                    <div className="template-config-box">
                      <div className="label-row">
                        <strong style={{ fontSize: "0.85rem" }}>
                          Header &amp; Dynamic Button Parameters
                        </strong>
                        {schema.paramCount === 0 &&
                        ((schema.header.format === "TEXT" &&
                          schema.header.hasDynamicParam) ||
                          schema.dynamicButtons.length > 0) ? (
                          <button
                            type="button"
                            className="inline-refresh-btn"
                            onClick={handleFillMetaExamples}
                          >
                            Fill Meta Examples
                          </button>
                        ) : null}
                      </div>

                      {["IMAGE", "VIDEO", "DOCUMENT"].includes(schema.header.format) && (
                        <div className="input-grid">
                          <div className="input-group">
                            <label htmlFor="test-header-url">
                              {schema.header.format} HTTPS Media URL{" "}
                              <span className="label-req">*</span>
                            </label>
                            <input
                              id="test-header-url"
                              type="url"
                              className="text-input"
                              value={headerConfig?.mediaLink || ""}
                              onChange={(e) =>
                                handleHeaderStateChange({ mediaLink: e.target.value })
                              }
                              placeholder="https://cdn.example.com/asset"
                            />
                            <span className="field-helper">
                              Must be a public HTTPS URL (no login wall · Images &lt;=5MB, Video &lt;=16MB, Docs &lt;=100MB).
                            </span>
                          </div>

                          {schema.header.format === "DOCUMENT" && (
                            <div className="input-group">
                              <label htmlFor="test-header-filename">
                                Document Filename
                              </label>
                              <input
                                id="test-header-filename"
                                type="text"
                                className="text-input"
                                value={headerConfig?.filename || ""}
                                onChange={(e) =>
                                  handleHeaderStateChange({ filename: e.target.value })
                                }
                                placeholder="statement.pdf"
                              />
                            </div>
                          )}
                        </div>
                      )}

                      {schema.header.format === "TEXT" &&
                        schema.header.hasDynamicParam && (
                          <div className="input-group">
                            <label htmlFor="test-header-text">
                              Header Variable ({schema.header.paramKey || "{{1}}"}){" "}
                              <span className="label-req">*</span>
                            </label>
                            <input
                              id="test-header-text"
                              type="text"
                              className="text-input"
                              value={headerConfig?.text || ""}
                              onChange={(e) =>
                                handleHeaderStateChange({ text: e.target.value })
                              }
                              placeholder={schema.header.example || "Header text"}
                            />
                          </div>
                        )}

                      {schema.dynamicButtons.map((btn) => {
                        const match = Array.isArray(buttonConfig)
                          ? buttonConfig.find(
                              (b) => Number(b.index) === Number(btn.index)
                            )
                          : null;
                        return (
                          <div key={btn.index} className="input-group">
                            <label htmlFor={`test-btn-${btn.index}`}>
                              Button &ldquo;{btn.text || `Button ${btn.index + 1}`}&rdquo; URL Suffix{" "}
                              <span className="label-req">*</span>
                            </label>
                            <input
                              id={`test-btn-${btn.index}`}
                              type="text"
                              className="text-input"
                              value={match?.text || ""}
                              onChange={(e) =>
                                handleButtonValueChange(btn.index, e.target.value)
                              }
                              placeholder={btn.example || "e.g. order-123"}
                            />
                            {btn.url ? (
                              <span className="field-helper mono-id">{btn.url}</span>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {schema.paramCount > 0 ? (
                    <div className="template-config-box">
                      <div className="label-row">
                        <strong style={{ fontSize: "0.85rem" }}>
                          Template Body Parameters ({schema.paramCount})
                        </strong>
                        <button
                          type="button"
                          className="inline-refresh-btn"
                          onClick={handleFillMetaExamples}
                        >
                          Fill Meta Examples
                        </button>
                      </div>

                      {Array.from({ length: schema.paramCount }).map((_, idx) => {
                        const label =
                          schema.parameterFormat === "NAMED" && schema.paramNames[idx]
                            ? schema.paramNames[idx]
                            : `param${idx + 1}`;
                        return (
                          <div key={label} className="input-group">
                            <label htmlFor={`test-param-${idx}`}>{label}</label>
                            <input
                              id={`test-param-${idx}`}
                              type="text"
                              className="text-input"
                              value={paramValues[idx] ?? ""}
                              onChange={(e) => {
                                const val = e.target.value;
                                setParamValues((prev) =>
                                  prev.map((item, i) => (i === idx ? val : item))
                                );
                              }}
                              placeholder={
                                schema.exampleParams[idx]
                                  ? `e.g. ${schema.exampleParams[idx]}`
                                  : `Enter ${label}`
                              }
                            />
                          </div>
                        );
                      })}
                    </div>
                  ) : selectedTemplate ? (
                    <div className="zero-param-note">
                      This template requires 0 body parameters — ready to dispatch immediately.
                    </div>
                  ) : null}
                </>
              )}
            </>
          )}

          {sendError ? <div className="alert-banner error">{sendError}</div> : null}

          <button
            type="submit"
            className="submit-broadcast-btn"
            disabled={
              sending ||
              (messageType === "template" &&
                (!selectedTemplate || schema.unsupportedReasons.length > 0))
            }
          >
            {sending ? "Sending Test..." : "Send Test Message"}
          </button>

          {receipt ? (
            <div className="receipt-card" role="status">
              <div className="receipt-header">
                <strong>Test Message Accepted by Meta</strong>
                <span className="field-helper">{formatDate(receipt.sentAt)}</span>
              </div>

              <div className="receipt-grid">
                <div className="preflight-item">
                  <span>Recipient</span>
                  <strong className="mono-id">+{receipt.phone}</strong>
                </div>
                <div className="preflight-item">
                  <span>Template / Mode</span>
                  <strong>
                    {receipt.templateName} ({receipt.languageCode})
                  </strong>
                </div>
                <div className="preflight-item" style={{ gridColumn: "1 / -1" }}>
                  <span>Meta Message ID</span>
                  <div className="id-copy-inline" style={{ marginTop: "0.2rem" }}>
                    <code className="id-code">{receipt.messageId}</code>
                    {receipt.wamid ? (
                      <button
                        type="button"
                        className="copy-mini-btn"
                        onClick={() => handleCopyWamid(receipt.wamid)}
                      >
                        {copiedWamid ? "Copied" : "Copy"}
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>

              <details className="collapsible-sample">
                <summary>View Raw Meta API Response (JSON)</summary>
                <pre className="code-block" style={{ marginTop: "0.5rem" }}>
                  {JSON.stringify(receipt.raw, null, 2)}
                </pre>
              </details>
            </div>
          ) : null}
        </form>

        <div className="sticky-preview-col">
          <WhatsAppTemplatePreview
            template={messageType === "template" ? selectedTemplate : null}
            recipientPhone={
              normalizedPhone ? `+${normalizedPhone}` : "+91 90000 00000"
            }
            paramValues={paramValues}
            headerConfig={headerConfig}
            buttonConfig={buttonConfig}
            previewMode={paramValues.some((v) => String(v).trim()) ? "csv" : "example"}
            hasCsvRow={false}
            emptyTitle={
              messageType === "text"
                ? "Plain Text Preview"
                : "Select a template to preview"
            }
            emptyDescription={
              messageType === "text"
                ? textBody.trim() ||
                  "Type your plain text message on the left to test direct delivery."
                : "Choose an approved Meta template to inspect its rendered preview."
            }
          />
        </div>
      </div>
    </div>
  );
}
