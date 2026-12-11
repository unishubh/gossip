import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api/client";
import {
  formatDate,
  getLocalDateTimeMin
} from "../../utils/formatters";
import {
  buildTemplateSampleCsv,
  extractTemplateSchema,
  validateHeaderConfigClient
} from "../../utils/templateHelpers";
import EmptyState from "../ui/EmptyState";
import WhatsAppTemplatePreview from "../WhatsAppTemplatePreview";

function makeTemplateKey(name, language) {
  return `${name || ""}::${language || "en_US"}`;
}

export default function NewCampaignView({
  templates = [],
  templatesLoading = false,
  templatesError = "",
  onRefreshTemplates,
  settings,
  draft,
  onDraftChange,
  onLaunchSuccess,
  onOpenTestFromDraft
}) {
  const fileInputRef = useRef(null);
  const copyTimerRef = useRef(null);
  const previewRequestIdRef = useRef(0);

  const [dragActive, setDragActive] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const [previewMode, setPreviewMode] = useState(() =>
    draft.csvPreview?.firstRow ? "csv" : "example"
  );
  const [showAllInvalid, setShowAllInvalid] = useState(false);
  const [saveAudienceEnabled, setSaveAudienceEnabled] = useState(
    Boolean(draft.saveAudienceName)
  );
  const [copiedSample, setCopiedSample] = useState(false);

  const [audiences, setAudiences] = useState([]);
  const [audiencesLoading, setAudiencesLoading] = useState(false);
  const [audiencesError, setAudiencesError] = useState("");
  const [selectedAudienceDetail, setSelectedAudienceDetail] = useState(null);

  const [submitting, setSubmitting] = useState(false);
  const [launchError, setLaunchError] = useState("");

  useEffect(() => {
    return () => {
      previewRequestIdRef.current += 1;
      if (copyTimerRef.current) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const updateDraft = useCallback(
    (patch) => {
      onDraftChange((prev) =>
        typeof patch === "function" ? patch(prev) : { ...prev, ...patch }
      );
    },
    [onDraftChange]
  );

  // Auto-select first approved template when templates load and draft has none
  useEffect(() => {
    if (templates.length === 0) return;
    const exactMatch = templates.find(
      (t) =>
        t.name === draft.templateName &&
        (t.language || "en_US") === (draft.languageCode || "en_US")
    );
    const nameMatch = templates.find((t) => t.name === draft.templateName);
    const chosen = exactMatch || nameMatch || templates[0];
    if (!exactMatch) {
      updateDraft({
        templateName: chosen.name,
        languageCode: chosen.language || "en_US",
        ...(nameMatch ? {} : { headerConfig: null, buttonConfig: null })
      });
    }
  }, [templates, draft.templateName, draft.languageCode, updateDraft]);

  const selectedTemplate = useMemo(() => {
    return (
      templates.find(
        (t) =>
          t.name === draft.templateName &&
          (t.language || "en_US") === (draft.languageCode || "en_US")
      ) ||
      templates.find((t) => t.name === draft.templateName) ||
      null
    );
  }, [templates, draft.templateName, draft.languageCode]);

  const schema = useMemo(
    () => extractTemplateSchema(selectedTemplate),
    [selectedTemplate]
  );

  const sampleCsvContent = useMemo(
    () => buildTemplateSampleCsv(selectedTemplate),
    [selectedTemplate]
  );

  const loadAudiences = useCallback(async () => {
    setAudiencesLoading(true);
    setAudiencesError("");
    try {
      const response = await api.listAudiences();
      setAudiences(Array.isArray(response?.data) ? response.data : []);
    } catch (err) {
      if (err.status !== 401) {
        setAudiencesError(err.message || "Failed to load saved audiences.");
      }
    } finally {
      setAudiencesLoading(false);
    }
  }, []);

  useEffect(() => {
    if (draft.sourceMode === "saved") {
      loadAudiences();
    }
  }, [draft.sourceMode, loadAudiences]);

  useEffect(() => {
    if (draft.sourceMode !== "saved") {
      setSelectedAudienceDetail(null);
      setPreviewMode(draft.csvPreview?.firstRow ? "csv" : "example");
      return undefined;
    }

    if (!draft.audienceId) {
      setSelectedAudienceDetail(null);
      setPreviewMode("example");
      return undefined;
    }

    let cancelled = false;
    setSelectedAudienceDetail(null);
    setPreviewMode("example");
    api
      .getAudience(draft.audienceId)
      .then((res) => {
        if (!cancelled) {
          const detail = res?.data || null;
          setSelectedAudienceDetail(detail);
          setPreviewMode(detail?.contacts?.[0] ? "csv" : "example");
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setSelectedAudienceDetail(null);
          setPreviewMode("example");
          if (err.status !== 401) {
            setAudiencesError(err.message || "Failed to load audience details.");
          }
        }
      });
    return () => {
      cancelled = true;
    };
  }, [draft.audienceId, draft.sourceMode, draft.csvPreview]);

  const runCsvPreview = useCallback(
    async (fileObj, targetSchema, tplKey) => {
      const requestId = ++previewRequestIdRef.current;

      if (!fileObj) {
        updateDraft({ csvPreview: null, csvPreviewKey: "" });
        setPreviewError("");
        setPreviewLoading(false);
        setPreviewMode("example");
        return;
      }

      setPreviewLoading(true);
      setPreviewError("");
      setShowAllInvalid(false);
      try {
        const fd = new FormData();
        fd.append("file", fileObj);
        fd.append("parameterFormat", targetSchema.parameterFormat);
        fd.append("paramNames", JSON.stringify(targetSchema.paramNames));
        fd.append("expectedParamCount", String(targetSchema.paramCount));

        const res = await api.previewCampaignCsv(fd);
        if (requestId !== previewRequestIdRef.current) return;

        const data = res?.data || null;
        updateDraft({ csvPreview: data, csvPreviewKey: tplKey });
        setPreviewMode(data?.firstRow ? "csv" : "example");
      } catch (err) {
        if (requestId !== previewRequestIdRef.current) return;
        updateDraft({ csvPreview: null, csvPreviewKey: "" });
        setPreviewMode("example");
        setPreviewError(err.message || "Failed to parse CSV file.");
      } finally {
        if (requestId === previewRequestIdRef.current) {
          setPreviewLoading(false);
        }
      }
    },
    [updateDraft]
  );

  // Re-validate CSV when template changes while a file is selected (skip if already validated for this key)
  useEffect(() => {
    if (!draft.file || !selectedTemplate) return;
    const currentKey = `${makeTemplateKey(draft.templateName, draft.languageCode)}::${
      draft.file.name
    }::${draft.file.size}::${draft.file.lastModified}`;
    if (draft.csvPreview && draft.csvPreviewKey === currentKey) {
      return;
    }
    runCsvPreview(draft.file, schema, currentKey);
  }, [
    draft.file,
    draft.templateName,
    draft.languageCode,
    draft.csvPreview,
    draft.csvPreviewKey,
    selectedTemplate,
    schema,
    runCsvPreview
  ]);

  const handleFilePicked = (fileObj) => {
    if (!fileObj) return;
    if (!/\.csv$/i.test(fileObj.name) && fileObj.type && !fileObj.type.includes("csv")) {
      setPreviewError("Please upload a valid .csv file.");
      return;
    }
    const key = `${makeTemplateKey(draft.templateName, draft.languageCode)}::${
      fileObj.name
    }::${fileObj.size}::${fileObj.lastModified}`;
    updateDraft({ file: fileObj, csvPreview: null, csvPreviewKey: "" });
    runCsvPreview(fileObj, schema, key);
  };

  const handleTemplateChange = (compositeValue) => {
    const [name, lang] = compositeValue.split("::");
    const chosen =
      templates.find(
        (t) => t.name === name && (t.language || "en_US") === (lang || "en_US")
      ) || templates.find((t) => t.name === name);
    updateDraft({
      templateName: chosen?.name || name,
      languageCode: chosen?.language || "en_US",
      headerConfig: null,
      buttonConfig: null
    });
    setLaunchError("");
  };

  const handleHeaderStateChange = (patch) => {
    const fmt = schema.header.format;
    const base = draft.headerConfig || {
      format: fmt,
      ...(schema.header.paramKey ? { paramKey: schema.header.paramKey } : {})
    };
    updateDraft({
      headerConfig: {
        ...base,
        format: fmt,
        ...patch
      }
    });
  };

  const handleButtonValueChange = (btnIndex, textVal) => {
    const current = Array.isArray(draft.buttonConfig) ? [...draft.buttonConfig] : [];
    const idx = current.findIndex((b) => Number(b.index) === Number(btnIndex));
    const entry = { index: btnIndex, subType: "url", text: textVal };
    if (idx >= 0) {
      current[idx] = entry;
    } else {
      current.push(entry);
    }
    updateDraft({ buttonConfig: current });
  };

  const handleCopySampleHeader = async () => {
    try {
      const headerLine = sampleCsvContent.split("\n")[0];
      await navigator.clipboard.writeText(headerLine);
      setCopiedSample(true);
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedSample(false), 1500);
    } catch {
      // Ignore clipboard error
    }
  };

  const handleDownloadSample = () => {
    const blob = new Blob([sampleCsvContent], { type: "text/csv;charset=utf-8" });
    const url = window.URL.createObjectURL(blob);
    try {
      const link = document.createElement("a");
      link.href = url;
      link.download = `${draft.templateName || "campaign"}_sample.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
    } finally {
      window.URL.revokeObjectURL(url);
    }
  };

  const handleDeleteSavedAudience = async (id) => {
    try {
      await api.deleteAudience(id);
      if (draft.audienceId === id) {
        updateDraft({ audienceId: "" });
      }
      await loadAudiences();
    } catch (err) {
      setLaunchError(err.message || "Failed to delete saved audience.");
    }
  };

  const headerValidationError = validateHeaderConfigClient(
    schema.header,
    draft.headerConfig,
    schema.parameterFormat
  );

  const missingButtonError = useMemo(() => {
    for (const btn of schema.dynamicButtons) {
      const match = Array.isArray(draft.buttonConfig)
        ? draft.buttonConfig.find((b) => Number(b.index) === Number(btn.index))
        : null;
      if (!match?.text?.trim()) {
        return `Please enter the dynamic URL parameter for button "${btn.text || btn.index}".`;
      }
    }
    return null;
  }, [schema.dynamicButtons, draft.buttonConfig]);

  const needsHeaderOrButtonInputs =
    ["IMAGE", "VIDEO", "DOCUMENT"].includes(schema.header.format) ||
    (schema.header.format === "TEXT" && schema.header.hasDynamicParam) ||
    schema.dynamicButtons.length > 0;

  const hasUnsupportedFeatures = schema.unsupportedReasons.length > 0;
  const csvPreview = draft.csvPreview;
  const hasMissingColumns =
    draft.sourceMode === "csv" &&
    Array.isArray(csvPreview?.missingColumns) &&
    csvPreview.missingColumns.length > 0;

  const firstPreviewRow =
    draft.sourceMode === "csv"
      ? csvPreview?.firstRow || null
      : selectedAudienceDetail?.contacts?.[0] || null;

  const audienceCountSummary =
    draft.sourceMode === "csv"
      ? csvPreview
        ? `${csvPreview.validCount} valid · ${csvPreview.invalidCount} skipped`
        : "No CSV uploaded"
      : selectedAudienceDetail
        ? `${selectedAudienceDetail.totalContacts} contacts (${selectedAudienceDetail.name})`
        : "Select a saved audience";

  const canLaunch =
    Boolean(selectedTemplate) &&
    !hasUnsupportedFeatures &&
    !headerValidationError &&
    !missingButtonError &&
    !hasMissingColumns &&
    !previewLoading &&
    !submitting &&
    (draft.sourceMode === "csv"
      ? Boolean(draft.file && (csvPreview?.validCount || 0) > 0)
      : Boolean(draft.audienceId && (selectedAudienceDetail?.totalContacts || 0) > 0));

  const handleLaunch = async (event) => {
    event.preventDefault();
    setLaunchError("");

    if (!selectedTemplate) {
      setLaunchError("Please select an approved Meta template.");
      return;
    }
    if (hasUnsupportedFeatures) {
      setLaunchError(
        `Unsupported template feature(s): ${schema.unsupportedReasons.join(", ")}`
      );
      return;
    }
    if (hasMissingColumns) {
      setLaunchError(
        `Missing required CSV column(s): ${csvPreview.missingColumns.join(", ")}`
      );
      return;
    }
    if (headerValidationError) {
      setLaunchError(headerValidationError);
      return;
    }
    if (missingButtonError) {
      setLaunchError(missingButtonError);
      return;
    }
    if (draft.scheduleEnabled) {
      if (!draft.scheduledAt) {
        setLaunchError("Please pick a future date and time to schedule this broadcast.");
        return;
      }
      const parsedTime = new Date(draft.scheduledAt);
      if (Number.isNaN(parsedTime.getTime()) || parsedTime.getTime() <= Date.now()) {
        setLaunchError("Scheduled time must be in the future.");
        return;
      }
    }

    setSubmitting(true);
    try {
      const fd = new FormData();
      fd.append("templateName", draft.templateName);
      fd.append("languageCode", draft.languageCode);
      fd.append("parameterFormat", schema.parameterFormat);
      fd.append("paramNames", JSON.stringify(schema.paramNames));
      fd.append("expectedParamCount", String(schema.paramCount));

      if (draft.headerConfig) {
        fd.append("headerConfig", JSON.stringify(draft.headerConfig));
      }
      if (Array.isArray(draft.buttonConfig) && draft.buttonConfig.length > 0) {
        fd.append("buttonConfig", JSON.stringify(draft.buttonConfig));
      }

      if (draft.sourceMode === "csv") {
        fd.append("file", draft.file);
        if (saveAudienceEnabled && draft.saveAudienceName.trim()) {
          fd.append("saveAudienceName", draft.saveAudienceName.trim());
        }
      } else {
        fd.append("audienceId", draft.audienceId);
      }

      if (draft.scheduleEnabled && draft.scheduledAt) {
        fd.append("scheduledAt", new Date(draft.scheduledAt).toISOString());
      }

      const res = await api.launchCampaign(fd);
      previewRequestIdRef.current += 1;
      setSaveAudienceEnabled(false);
      updateDraft({
        file: null,
        csvPreview: null,
        csvPreviewKey: "",
        saveAudienceName: "",
        scheduledAt: "",
        scheduleEnabled: false,
        returnToCreateFromTest: false
      });
      onLaunchSuccess?.(res?.campaignId);
    } catch (err) {
      setLaunchError(err.message || "Failed to launch campaign.");
    } finally {
      setSubmitting(false);
    }
  };

  if (!templatesLoading && templates.length === 0) {
    return (
      <section className="glass-panel">
        <EmptyState
          title={
            templatesError
              ? "Unable to fetch approved Meta templates"
              : "No approved WhatsApp templates found"
          }
          description={
            templatesError ||
            "Verify WABA_ID and WHATSAPP_ACCESS_TOKEN in your backend environment and ensure at least one template has APPROVED status in Meta Business Manager."
          }
          actionLabel="Refresh Templates"
          onAction={onRefreshTemplates}
        />
      </section>
    );
  }

  const invalidRows = Array.isArray(csvPreview?.invalidRows)
    ? csvPreview.invalidRows
    : [];
  const visibleInvalidRows = showAllInvalid
    ? invalidRows
    : invalidRows.slice(0, 10);

  return (
    <div className="two-column-layout">
      <form className="glass-panel campaign-form" onSubmit={handleLaunch}>
        <div className="form-panel-header">
          <div className="step-label-bar">
            <span className="step-pill">Step 1</span>
            <span>Choose Approved Template</span>
          </div>
          <p>
            Template language and variables lock to Meta&apos;s schema so broadcasts never fail validation.
          </p>
        </div>

        {templatesError ? (
          <div className="alert-banner error">{templatesError}</div>
        ) : null}

        <div className="input-grid">
          <div className="input-group">
            <div className="label-row">
              <label htmlFor="campaign-template-select">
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
              id="campaign-template-select"
              className="select-input"
              value={makeTemplateKey(draft.templateName, draft.languageCode)}
              onChange={(e) => handleTemplateChange(e.target.value)}
              disabled={templatesLoading}
            >
              {templates.map((tpl) => {
                const key = makeTemplateKey(tpl.name, tpl.language);
                return (
                  <option key={key} value={key}>
                    {tpl.name} · {tpl.language} ({tpl.category || "MARKETING"})
                  </option>
                );
              })}
            </select>
          </div>

          <div className="input-group">
            <label>Language Code (Locked)</label>
            <div className="locked-pill-field">
              <span className="mono-id">{draft.languageCode || "en_US"}</span>
              <span className="field-helper">{schema.parameterFormat}</span>
            </div>
          </div>
        </div>

        {hasUnsupportedFeatures ? (
          <div className="alert-banner error">
            Unsupported template component(s):{" "}
            {schema.unsupportedReasons.join(", ")}. Please choose another template.
          </div>
        ) : null}

        {needsHeaderOrButtonInputs && (
          <div className="template-config-box">
            <div className="step-label-bar">
              <span className="step-pill">Step 2</span>
              <span>Configure Header &amp; Dynamic Buttons</span>
            </div>

            {["IMAGE", "VIDEO", "DOCUMENT"].includes(schema.header.format) && (
              <div className="input-grid">
                <div className="input-group">
                  <label htmlFor="header-media-url">
                    {schema.header.format} HTTPS Media URL{" "}
                    <span className="label-req">*</span>
                  </label>
                  <input
                    id="header-media-url"
                    type="url"
                    className="text-input"
                    value={draft.headerConfig?.mediaLink || ""}
                    onChange={(e) =>
                      handleHeaderStateChange({ mediaLink: e.target.value })
                    }
                    placeholder="https://cdn.example.com/campaign-asset"
                  />
                  <span className="field-helper">
                    Must be a public HTTPS URL (no login wall · Images &lt;=5MB, Video &lt;=16MB, Docs &lt;=100MB).
                  </span>
                </div>

                {schema.header.format === "DOCUMENT" && (
                  <div className="input-group">
                    <label htmlFor="header-doc-filename">
                      Document Display Filename
                    </label>
                    <input
                      id="header-doc-filename"
                      type="text"
                      className="text-input"
                      value={draft.headerConfig?.filename || ""}
                      onChange={(e) =>
                        handleHeaderStateChange({ filename: e.target.value })
                      }
                      placeholder="brochure.pdf"
                    />
                  </div>
                )}
              </div>
            )}

            {schema.header.format === "TEXT" && schema.header.hasDynamicParam && (
              <div className="input-group">
                <label htmlFor="header-text-param">
                  Header Variable ({schema.header.paramKey || "{{1}}"}){" "}
                  <span className="label-req">*</span>
                </label>
                <input
                  id="header-text-param"
                  type="text"
                  className="text-input"
                  value={draft.headerConfig?.text || ""}
                  onChange={(e) =>
                    handleHeaderStateChange({ text: e.target.value })
                  }
                  placeholder={schema.header.example || "Header value"}
                />
              </div>
            )}

            {schema.dynamicButtons.map((btn) => {
              const current = Array.isArray(draft.buttonConfig)
                ? draft.buttonConfig.find((b) => Number(b.index) === Number(btn.index))
                : null;
              return (
                <div key={btn.index} className="input-group">
                  <label htmlFor={`btn-param-${btn.index}`}>
                    Button &ldquo;{btn.text || `Button ${btn.index + 1}`}&rdquo; URL Suffix{" "}
                    <span className="label-req">*</span>
                  </label>
                  <input
                    id={`btn-param-${btn.index}`}
                    type="text"
                    className="text-input"
                    value={current?.text || ""}
                    onChange={(e) =>
                      handleButtonValueChange(btn.index, e.target.value)
                    }
                    placeholder={btn.example || "e.g. order-12345"}
                  />
                  {btn.url ? (
                    <span className="field-helper mono-id">{btn.url}</span>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}

        <div className="template-config-box">
          <div className="label-row">
            <div className="step-label-bar">
              <span className="step-pill">Audience</span>
              <span>Select Recipients</span>
            </div>

            <div className="segmented-toggle" role="tablist" aria-label="Audience source">
              <button
                type="button"
                role="tab"
                aria-selected={draft.sourceMode === "csv"}
                className={`segmented-btn ${draft.sourceMode === "csv" ? "active" : ""}`}
                onClick={() => updateDraft({ sourceMode: "csv" })}
              >
                Upload CSV
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={draft.sourceMode === "saved"}
                className={`segmented-btn ${draft.sourceMode === "saved" ? "active" : ""}`}
                onClick={() => updateDraft({ sourceMode: "saved" })}
              >
                Saved Audience
              </button>
            </div>
          </div>

          {draft.sourceMode === "csv" ? (
            <>
              <div className="sample-csv-preview">
                <div className="sample-header">
                  <span>Expected CSV Schema</span>
                  <div className="sample-actions-row">
                    <button
                      type="button"
                      className="sample-copy-btn"
                      onClick={handleCopySampleHeader}
                    >
                      {copiedSample ? "Copied" : "Copy Header"}
                    </button>
                    <button
                      type="button"
                      className="sample-copy-btn download-sample-btn"
                      onClick={handleDownloadSample}
                    >
                      Download Sample CSV
                    </button>
                  </div>
                </div>

                <div className="csv-schema-chips">
                  <div className="schema-chip required-phone">
                    <strong>phone</strong>
                    <small>Required (+{settings?.defaultCountryCode || "91"} default)</small>
                  </div>
                  {Array.from({ length: schema.paramCount }).map((_, idx) => {
                    const col =
                      schema.parameterFormat === "NAMED" && schema.paramNames[idx]
                        ? schema.paramNames[idx]
                        : `param${idx + 1}`;
                    return (
                      <div key={col} className="schema-chip">
                        <strong>{col}</strong>
                        <small>{schema.exampleParams[idx] || "Variable"}</small>
                      </div>
                    );
                  })}
                </div>

                <details className="collapsible-sample">
                  <summary>View Raw CSV Sample</summary>
                  <pre className="code-block" style={{ marginTop: "0.5rem" }}>
                    {sampleCsvContent}
                  </pre>
                </details>
              </div>

              <div
                className={`dropzone ${dragActive ? "dragover" : ""} ${
                  draft.file ? "has-file" : ""
                }`}
                role={draft.file ? undefined : "button"}
                tabIndex={draft.file ? undefined : 0}
                aria-label={draft.file ? undefined : "Upload audience CSV file"}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragActive(false);
                  const dropped = e.dataTransfer?.files?.[0];
                  if (dropped) handleFilePicked(dropped);
                }}
                onClick={() => {
                  if (!draft.file) fileInputRef.current?.click();
                }}
                onKeyDown={(e) => {
                  if (!draft.file && (e.key === "Enter" || e.key === " ")) {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".csv,text/csv"
                  hidden
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleFilePicked(f);
                    e.target.value = "";
                  }}
                />

                {!draft.file ? (
                  <div className="dropzone-idle">
                    <strong>Drop your audience CSV here or click to browse</strong>
                    <span>Up to 5 MB · 10-digit phones auto-prefix +{settings?.defaultCountryCode || "91"}</span>
                  </div>
                ) : (
                  <div className="file-selected-view">
                    <div className="file-details">
                      <strong>{draft.file.name}</strong>
                      <span>
                        {(draft.file.size / 1024).toFixed(1)} KB{" "}
                        {previewLoading ? "· Validating..." : ""}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="file-remove-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        previewRequestIdRef.current += 1;
                        setPreviewLoading(false);
                        setPreviewMode("example");
                        updateDraft({ file: null, csvPreview: null, csvPreviewKey: "" });
                        setPreviewError("");
                      }}
                    >
                      Remove
                    </button>
                  </div>
                )}
              </div>

              {previewError ? (
                <div className="alert-banner error">{previewError}</div>
              ) : null}

              {csvPreview ? (
                <div className="csv-validation-stack">
                  <div
                    className={`csv-validation-banner ${
                      csvPreview.validCount > 0 ? "good" : "error"
                    }`}
                  >
                    Parsed {csvPreview.total} row(s): {csvPreview.validCount} ready ·{" "}
                    {csvPreview.invalidCount} invalid
                  </div>

                  {csvPreview.headerWarning ? (
                    <div className="csv-validation-banner warning">
                      {csvPreview.headerWarning}
                    </div>
                  ) : null}

                  {hasMissingColumns ? (
                    <div className="csv-validation-banner error">
                      Missing required CSV column(s):{" "}
                      {csvPreview.missingColumns.join(", ")}
                    </div>
                  ) : null}

                  {invalidRows.length > 0 ? (
                    <div className="inline-invalid-panel">
                      <div className="label-row">
                        <strong>
                          Skipped Invalid Rows ({invalidRows.length})
                        </strong>
                        {invalidRows.length > 10 ? (
                          <button
                            type="button"
                            className="inline-refresh-btn"
                            onClick={() => setShowAllInvalid((s) => !s)}
                          >
                            {showAllInvalid
                              ? "Show First 10"
                              : `Show All (${invalidRows.length})`}
                          </button>
                        ) : null}
                      </div>

                      <div className="inline-invalid-table">
                        {visibleInvalidRows.map((item, idx) => (
                          <div key={idx} className="inline-invalid-row">
                            <span className="mono-id">Row {item.row}</span>
                            <span className="mono-id">{item.phone || "—"}</span>
                            <span className="field-error-hint">{item.reason}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {csvPreview.validCount > 0 && (
                    <div className="input-group" style={{ marginTop: "0.35rem" }}>
                      <label style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                        <input
                          type="checkbox"
                          checked={saveAudienceEnabled}
                          onChange={(e) => {
                            setSaveAudienceEnabled(e.target.checked);
                            if (!e.target.checked) {
                              updateDraft({ saveAudienceName: "" });
                            }
                          }}
                        />
                        <span>Save valid contacts as a reusable audience</span>
                      </label>
                      {saveAudienceEnabled ? (
                        <input
                          type="text"
                          className="text-input"
                          value={draft.saveAudienceName}
                          onChange={(e) =>
                            updateDraft({ saveAudienceName: e.target.value })
                          }
                          placeholder="e.g. Q4 VIP Buyers"
                        />
                      ) : null}
                    </div>
                  )}
                </div>
              ) : null}
            </>
          ) : (
            <div className="saved-audience-list">
              {audiencesError ? (
                <div className="alert-banner error">{audiencesError}</div>
              ) : null}
              {audiencesLoading ? (
                <span className="field-helper">Loading saved audiences...</span>
              ) : audiences.length === 0 ? (
                <div className="csv-validation-banner neutral">
                  No saved audiences yet. Upload a CSV and check &ldquo;Save valid contacts&rdquo; to create one.
                </div>
              ) : (
                audiences.map((aud) => (
                  <div
                    key={aud.id}
                    className={`saved-audience-item ${
                      draft.audienceId === aud.id ? "selected" : ""
                    }`}
                  >
                    <button
                      type="button"
                      className="saved-audience-select"
                      aria-pressed={draft.audienceId === aud.id}
                      onClick={() => updateDraft({ audienceId: aud.id })}
                    >
                      <strong>{aud.name}</strong>
                      <span className="field-helper">
                        {aud.totalContacts} contacts · Created {formatDate(aud.createdAt)}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="icon-delete-btn"
                      onClick={() => handleDeleteSavedAudience(aud.id)}
                      aria-label={`Delete audience ${aud.name}`}
                    >
                      Delete
                    </button>
                  </div>
                ))
              )}
            </div>
          )}
        </div>

        <div className="template-config-box">
          <div className="label-row">
            <div className="step-label-bar">
              <span className="step-pill">Schedule</span>
              <span>Delivery Timing</span>
            </div>
            <div className="segmented-toggle">
              <button
                type="button"
                className={`segmented-btn ${!draft.scheduleEnabled ? "active" : ""}`}
                onClick={() =>
                  updateDraft({ scheduleEnabled: false, scheduledAt: "" })
                }
              >
                Send Immediately
              </button>
              <button
                type="button"
                className={`segmented-btn ${draft.scheduleEnabled ? "active" : ""}`}
                onClick={() => updateDraft({ scheduleEnabled: true })}
              >
                Schedule Later
              </button>
            </div>
          </div>

          {draft.scheduleEnabled ? (
            <div className="input-group">
              <label htmlFor="campaign-schedule-dt">
                Launch Date &amp; Time <span className="label-req">*</span>
              </label>
              <input
                id="campaign-schedule-dt"
                type="datetime-local"
                className="text-input"
                min={getLocalDateTimeMin()}
                value={draft.scheduledAt}
                onChange={(e) => updateDraft({ scheduledAt: e.target.value })}
              />
              <span className="field-helper">
                Local timezone ({Intl.DateTimeFormat().resolvedOptions().timeZone || "Local"}) · Dispatched automatically within 30s.
              </span>
            </div>
          ) : null}
        </div>

        <div className="preflight-card">
          <strong style={{ fontSize: "0.88rem" }}>Pre-Flight Launch Summary</strong>
          <div className="preflight-grid">
            <div className="preflight-item">
              <span>Template</span>
              <strong>
                {draft.templateName || "—"} ({draft.languageCode})
              </strong>
            </div>
            <div className="preflight-item">
              <span>Audience</span>
              <strong>{audienceCountSummary}</strong>
            </div>
            <div className="preflight-item">
              <span>Header / Buttons</span>
              <strong>
                {schema.header.format === "NONE"
                  ? "Text only"
                  : `${schema.header.format} header`}
                {schema.dynamicButtons.length > 0
                  ? ` · ${schema.dynamicButtons.length} dynamic URL`
                  : ""}
              </strong>
            </div>
            <div className="preflight-item">
              <span>Timing &amp; Est. Duration</span>
              <strong>
                {draft.scheduleEnabled
                  ? draft.scheduledAt
                    ? formatDate(draft.scheduledAt)
                    : "Select date & time"
                  : "Immediate"}
                {(() => {
                  const count =
                    draft.sourceMode === "csv"
                      ? csvPreview?.validCount || 0
                      : selectedAudienceDetail?.totalContacts || 0;
                  if (count <= 0) return "";
                  const secs = Math.ceil(
                    (count * (settings?.messageDelayMs ?? 2000)) / 1000
                  );
                  return secs < 60
                    ? ` (~${secs}s)`
                    : ` (~${Math.ceil(secs / 60)}m)`;
                })()}
              </strong>
            </div>
          </div>
        </div>

        {launchError ? <div className="alert-banner error">{launchError}</div> : null}

        <div className="campaign-action-row">
          <button
            type="button"
            className="btn-secondary"
            onClick={onOpenTestFromDraft}
            disabled={!selectedTemplate}
          >
            Send Test First
          </button>

          <button
            type="submit"
            className="submit-broadcast-btn"
            style={{ flex: 1 }}
            disabled={!canLaunch}
          >
            {submitting
              ? "Submitting..."
              : draft.scheduleEnabled
                ? "Schedule Campaign"
                : "Launch Campaign"}
          </button>
        </div>
      </form>

      <div className="sticky-preview-col">
        <WhatsAppTemplatePreview
          template={selectedTemplate}
          recipientPhone={
            firstPreviewRow?.phone ? `+${firstPreviewRow.phone}` : undefined
          }
          paramValues={firstPreviewRow?.params || null}
          headerConfig={draft.headerConfig}
          buttonConfig={draft.buttonConfig}
          previewMode={previewMode}
          hasCsvRow={Boolean(firstPreviewRow)}
          liveRowLabel={
            draft.sourceMode === "saved" ? "Audience Contact 1" : "Your CSV Row 1"
          }
          onPreviewModeChange={setPreviewMode}
        />
      </div>
    </div>
  );
}
