import BASE_URL from "../config.js";

const TOKEN_STORAGE_KEY = "gossip_auth_token";
let unauthorizedListener = null;

export function getAuthToken() {
  try {
    return window.localStorage.getItem(TOKEN_STORAGE_KEY) || "";
  } catch {
    return "";
  }
}

export function setAuthToken(token) {
  try {
    if (token) {
      window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      window.localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota / private mode failures
  }
}

export function clearAuthToken() {
  setAuthToken("");
}

export function onUnauthorized(listener) {
  unauthorizedListener = typeof listener === "function" ? listener : null;
  return () => {
    if (unauthorizedListener === listener) {
      unauthorizedListener = null;
    }
  };
}

function buildUrl(path) {
  if (/^https?:\/\//i.test(path)) return path;
  const cleanBase = String(BASE_URL || "").replace(/\/+$/, "");
  const cleanPath = String(path || "").startsWith("/") ? path : `/${path}`;
  return `${cleanBase}${cleanPath}`;
}

export async function apiRequest(path, options = {}) {
  const { headers = {}, body, skipAuthRedirect = false, ...rest } = options;
  const reqHeaders = new Headers(headers);

  const token = getAuthToken();
  if (token && !reqHeaders.has("Authorization")) {
    reqHeaders.set("Authorization", `Bearer ${token}`);
  }

  const isFormData = typeof FormData !== "undefined" && body instanceof FormData;
  if (body && !isFormData && !reqHeaders.has("Content-Type")) {
    reqHeaders.set("Content-Type", "application/json");
  }

  const response = await fetch(buildUrl(path), {
    ...rest,
    headers: reqHeaders,
    body
  });

  if (response.status === 401 && !skipAuthRedirect) {
    clearAuthToken();
    if (unauthorizedListener) {
      unauthorizedListener();
    }
  }

  let data = null;
  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    data = await response.json().catch(() => null);
  } else {
    const text = await response.text().catch(() => "");
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text ? { message: text } : null;
    }
  }

  if (!response.ok) {
    const error = new Error(
      data?.error || data?.message || `Request failed (${response.status})`
    );
    error.status = response.status;
    error.details = data?.details || data?.missingColumns || null;
    error.payload = data;
    throw error;
  }

  return data;
}

export async function downloadAuthenticatedFile(path, fallbackFilename = "report.csv") {
  const reqHeaders = new Headers();
  const token = getAuthToken();
  if (token) {
    reqHeaders.set("Authorization", `Bearer ${token}`);
  }

  const response = await fetch(buildUrl(path), {
    method: "GET",
    headers: reqHeaders
  });

  if (response.status === 401) {
    clearAuthToken();
    if (unauthorizedListener) {
      unauthorizedListener();
    }
    throw new Error("Authentication required");
  }

  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(data?.error || `Export failed (${response.status})`);
  }

  const disposition = response.headers.get("content-disposition") || "";
  const match =
    disposition.match(/filename="([^"]+)"/i) ||
    disposition.match(/filename=([^;\s]+)/i);
  const rawName = (match?.[1] || fallbackFilename).trim();
  const filename = rawName.replace(/[/\\]/g, "_") || fallbackFilename;

  const blob = await response.blob();
  const objectUrl = window.URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    window.URL.revokeObjectURL(objectUrl);
  }
}

export const api = {
  authStatus: () => apiRequest("/auth/status", { skipAuthRedirect: true }),
  login: (password) =>
    apiRequest("/auth/login", {
      method: "POST",
      body: JSON.stringify({ password }),
      skipAuthRedirect: true
    }),

  listCampaigns: () => apiRequest("/campaign"),
  getCampaign: (id) => apiRequest(`/campaign/${encodeURIComponent(id)}`),
  getCampaignRecords: (id) =>
    apiRequest(`/campaign/${encodeURIComponent(id)}/records`),
  listAllRecords: () => apiRequest("/campaign/records"),
  previewCampaignCsv: (formData) =>
    apiRequest("/campaign/preview", { method: "POST", body: formData }),
  launchCampaign: (formData) =>
    apiRequest("/campaign", { method: "POST", body: formData }),
  pauseCampaign: (id) =>
    apiRequest(`/campaign/${encodeURIComponent(id)}/pause`, { method: "POST" }),
  cancelCampaign: (id) =>
    apiRequest(`/campaign/${encodeURIComponent(id)}/cancel`, { method: "POST" }),
  resumeCampaign: (id, overrides = {}) =>
    apiRequest(`/campaign/${encodeURIComponent(id)}/resume`, {
      method: "POST",
      body: JSON.stringify(overrides)
    }),
  retryFailedCampaign: (id, overrides = {}) =>
    apiRequest(`/campaign/${encodeURIComponent(id)}/retry-failed`, {
      method: "POST",
      body: JSON.stringify(overrides)
    }),
  deleteCampaign: (id) =>
    apiRequest(`/campaign/${encodeURIComponent(id)}`, { method: "DELETE" }),
  exportCampaignReport: (id) =>
    downloadAuthenticatedFile(
      `/campaign/${encodeURIComponent(id)}/export`,
      `campaign_${String(id).slice(0, 8)}_report.csv`
    ),

  fetchTemplates: () => apiRequest("/templates"),
  sendTest: (payload) =>
    apiRequest("/send-test", {
      method: "POST",
      body: JSON.stringify(payload)
    }),

  getSettings: () => apiRequest("/settings"),
  updateSettings: (payload) =>
    apiRequest("/settings", {
      method: "PUT",
      body: JSON.stringify(payload)
    }),

  listAudiences: () => apiRequest("/audiences"),
  getAudience: (id) => apiRequest(`/audiences/${encodeURIComponent(id)}`),
  createAudience: (payloadOrFormData) =>
    apiRequest("/audiences", {
      method: "POST",
      body:
        typeof FormData !== "undefined" && payloadOrFormData instanceof FormData
          ? payloadOrFormData
          : JSON.stringify(payloadOrFormData)
    }),
  deleteAudience: (id) =>
    apiRequest(`/audiences/${encodeURIComponent(id)}`, { method: "DELETE" })
};
