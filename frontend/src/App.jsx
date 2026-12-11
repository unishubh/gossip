import React, { useCallback, useEffect, useMemo, useState } from "react";
import { api, onUnauthorized } from "./api/client";
import AuthGateModal from "./components/AuthGateModal";
import SettingsModal from "./components/SettingsModal";
import Sidebar from "./components/Sidebar";
import CampaignsView from "./components/views/CampaignsView";
import LiveMonitorView from "./components/views/LiveMonitorView";
import NewCampaignView from "./components/views/NewCampaignView";
import SendTestView from "./components/views/SendTestView";

const VIEW_HEADERS = {
  campaigns: {
    title: "Campaigns Overview",
    subtitle: "Monitor broadcast history, delivery health, and recipient telemetry"
  },
  create: {
    title: "Launch Campaign",
    subtitle: "Compose approved Meta templates, configure media headers, and target audiences"
  },
  test: {
    title: "Test Message Console",
    subtitle: "Validate template formatting and dynamic parameters on a single device before launch"
  },
  monitor: {
    title: "Live Delivery Monitor",
    subtitle: "Real-time telemetry, failure recovery, and CSV report export"
  }
};

export default function App() {
  const [activeView, setActiveView] = useState("campaigns");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const [authState, setAuthState] = useState({
    checking: true,
    unlocked: true
  });

  const [settings, setSettings] = useState({
    defaultTestPhone: "",
    defaultCountryCode: "91",
    messageDelayMs: 2000
  });

  const [campaigns, setCampaigns] = useState([]);
  const [summary, setSummary] = useState(null);
  const [campaignsLoading, setCampaignsLoading] = useState(true);
  const [campaignsError, setCampaignsError] = useState("");

  const [templates, setTemplates] = useState([]);
  const [templatesLoading, setTemplatesLoading] = useState(true);
  const [templatesError, setTemplatesError] = useState("");

  const [monitorId, setMonitorId] = useState("");

  const [campaignDraft, setCampaignDraft] = useState({
    templateName: "",
    languageCode: "en_US",
    headerConfig: null,
    buttonConfig: null,
    sourceMode: "csv",
    file: null,
    csvPreview: null,
    audienceId: "",
    saveAudienceName: "",
    scheduledAt: "",
    scheduleEnabled: false,
    returnToCreateFromTest: false
  });

  const refreshCampaigns = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setCampaignsLoading(true);
    try {
      const response = await api.listCampaigns();
      setCampaigns(Array.isArray(response?.data) ? response.data : []);
      setSummary(response?.summary || null);
      setCampaignsError("");
    } catch (error) {
      if (error.status !== 401) {
        setCampaignsError(error.message || "Failed to load campaigns");
      }
    } finally {
      if (!silent) setCampaignsLoading(false);
    }
  }, []);

  const refreshTemplates = useCallback(async () => {
    setTemplatesLoading(true);
    try {
      const response = await api.fetchTemplates();
      setTemplates(Array.isArray(response?.data) ? response.data : []);
      setTemplatesError("");
    } catch (error) {
      if (error.status !== 401) {
        setTemplatesError(error.message || "Failed to load Meta templates");
      }
    } finally {
      setTemplatesLoading(false);
    }
  }, []);

  const refreshSettings = useCallback(async () => {
    try {
      const response = await api.getSettings();
      if (response?.data) {
        setSettings(response.data);
      }
    } catch (error) {
      // Auth modal handler takes care of 401; ignore non-fatal background load issues
    }
  }, []);

  const bootstrapWorkspace = useCallback(async () => {
    setAuthState({ checking: true, unlocked: true });
    try {
      const status = await api.authStatus();
      if (status?.authEnabled && !status?.authenticated) {
        setAuthState({ checking: false, unlocked: false });
        setCampaignsLoading(false);
        setTemplatesLoading(false);
        return;
      }
      setAuthState({ checking: false, unlocked: true });
      await Promise.all([refreshCampaigns(), refreshTemplates(), refreshSettings()]);
    } catch {
      setAuthState({ checking: false, unlocked: true });
      await Promise.all([refreshCampaigns(), refreshTemplates(), refreshSettings()]);
    }
  }, [refreshCampaigns, refreshTemplates, refreshSettings]);

  useEffect(() => {
    const unsubscribe = onUnauthorized(() => {
      setAuthState({ checking: false, unlocked: false });
    });
    bootstrapWorkspace();
    return unsubscribe;
  }, [bootstrapWorkspace]);

  const hasActiveCampaign = useMemo(
    () => campaigns.some((item) => item.status === "processing"),
    [campaigns]
  );

  const silentRefreshCampaigns = useCallback(
    () => refreshCampaigns({ silent: true }),
    [refreshCampaigns]
  );

  useEffect(() => {
    if (authState.checking || !authState.unlocked) return undefined;
    if (!hasActiveCampaign && activeView !== "monitor") return undefined;

    const interval = window.setInterval(() => {
      silentRefreshCampaigns();
    }, 3500);
    return () => window.clearInterval(interval);
  }, [authState.checking, authState.unlocked, hasActiveCampaign, activeView, silentRefreshCampaigns]);

  const handleSelectView = useCallback(
    (nextView) => {
      setActiveView(nextView);
      if (nextView !== "test") {
        setCampaignDraft((prev) =>
          prev.returnToCreateFromTest
            ? { ...prev, returnToCreateFromTest: false }
            : prev
        );
      }
      if (authState.unlocked && (nextView === "campaigns" || nextView === "monitor")) {
        refreshCampaigns({ silent: true });
      }
    },
    [authState.unlocked, refreshCampaigns]
  );
  const handleOpenMonitor = useCallback((campaignId) => {
    setMonitorId(campaignId || "");
    handleSelectView("monitor");
  }, [handleSelectView]);

  const viewMeta = VIEW_HEADERS[activeView] || VIEW_HEADERS.campaigns;
  const apiStatusLabel = authState.checking
    ? "Checking..."
    : !authState.unlocked
      ? "Auth Locked"
      : templatesError
        ? "Meta Check"
        : "API Connected";
  const apiStatusTone = authState.checking
    ? "checking"
    : !authState.unlocked
      ? "locked"
      : "ready";

  return (
    <div className={`app-shell ${sidebarCollapsed ? "sidebar-collapsed" : ""}`}>
      <Sidebar
        activeView={activeView}
        onSelectView={handleSelectView}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
        mobileOpen={mobileMenuOpen}
        onToggleMobile={setMobileMenuOpen}
        campaignsCount={campaigns.length}
        hasActiveCampaign={hasActiveCampaign}
        apiStatusLabel={apiStatusLabel}
        apiStatusTone={apiStatusTone}
        settings={settings}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <main className="main-panel">
        <header className="topbar">
          <div>
            <div className="topbar-breadcrumb">
              <span>Gossip Studio</span>
              <span className="separator">/</span>
              <span className="current">{viewMeta.title}</span>
            </div>
            <h1 className="page-heading">{viewMeta.title}</h1>
            <p className="page-subheading">{viewMeta.subtitle}</p>
          </div>
          {activeView !== "create" && (
            <button
              type="button"
              className="action-pill-button"
              onClick={() => handleSelectView("create")}
            >
              + New Campaign
            </button>
          )}
        </header>

        {activeView === "campaigns" && (
          <CampaignsView
            campaigns={campaigns}
            summary={summary}
            loading={campaignsLoading}
            error={campaignsError}
            onRefresh={refreshCampaigns}
            onOpenMonitor={handleOpenMonitor}
            onCreateCampaign={() => setActiveView("create")}
            onSendTest={() => setActiveView("test")}
          />
        )}

        {activeView === "create" && (
          <NewCampaignView
            templates={templates}
            templatesLoading={templatesLoading}
            templatesError={templatesError}
            onRefreshTemplates={refreshTemplates}
            settings={settings}
            draft={campaignDraft}
            onDraftChange={setCampaignDraft}
            onLaunchSuccess={(campaignId) => {
              refreshCampaigns({ silent: true });
              handleOpenMonitor(campaignId);
            }}
            onOpenTestFromDraft={() => {
              setCampaignDraft((prev) => ({
                ...prev,
                returnToCreateFromTest: true
              }));
              setActiveView("test");
            }}
          />
        )}

        {activeView === "test" && (
          <SendTestView
            templates={templates}
            templatesLoading={templatesLoading}
            templatesError={templatesError}
            onRefreshTemplates={refreshTemplates}
            settings={settings}
            draft={campaignDraft}
            onBackToCampaign={() => {
              setCampaignDraft((prev) => ({
                ...prev,
                returnToCreateFromTest: false
              }));
              setActiveView("create");
            }}
          />
        )}

        {activeView === "monitor" && (
          <LiveMonitorView
            monitorId={monitorId}
            onMonitorIdChange={setMonitorId}
            campaigns={campaigns}
            onCampaignsUpdated={silentRefreshCampaigns}
            onOpenSettings={() => setSettingsOpen(true)}
          />
        )}
      </main>

      <SettingsModal
        open={settingsOpen}
        settings={settings}
        onClose={() => setSettingsOpen(false)}
        onSaved={(updated) => setSettings(updated)}
      />

      <AuthGateModal
        open={!authState.checking && !authState.unlocked}
        onAuthenticated={bootstrapWorkspace}
      />
    </div>
  );
}
