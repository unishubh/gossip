const { all, run, transaction } = require("./dbService");
const { DEFAULT_COUNTRY_CODE, normalizePhoneNumber } = require("../utils/phone");

const MIN_DELAY_MS = 250;
const MAX_DELAY_MS = 60000;
const FALLBACK_DELAY_MS = 2000;

function parseBoundedDelay(rawValue, fallback = FALLBACK_DELAY_MS) {
  const parsed = Number(rawValue);
  if (Number.isFinite(parsed) && parsed >= MIN_DELAY_MS && parsed <= MAX_DELAY_MS) {
    return Math.round(parsed);
  }
  return fallback;
}

function getDefaultSettings() {
  return {
    defaultTestPhone: (process.env.DEFAULT_TEST_PHONE || "").trim(),
    defaultCountryCode:
      process.env.DEFAULT_COUNTRY_CODE !== undefined
        ? String(process.env.DEFAULT_COUNTRY_CODE).replace(/\D/g, "")
        : DEFAULT_COUNTRY_CODE,
    messageDelayMs: parseBoundedDelay(
      process.env.MESSAGE_DELAY_MS ?? FALLBACK_DELAY_MS,
      FALLBACK_DELAY_MS
    )
  };
}

function getWorkspaceSettings() {
  const defaults = getDefaultSettings();
  const rows = all("SELECT key, value FROM workspace_settings");
  const stored = new Map(rows.map((r) => [r.key, r.value]));

  return {
    defaultTestPhone: stored.has("defaultTestPhone")
      ? String(stored.get("defaultTestPhone") ?? "").trim()
      : defaults.defaultTestPhone,
    defaultCountryCode: stored.has("defaultCountryCode")
      ? String(stored.get("defaultCountryCode") ?? "").replace(/\D/g, "")
      : defaults.defaultCountryCode,
    messageDelayMs: stored.has("messageDelayMs")
      ? parseBoundedDelay(stored.get("messageDelayMs"), defaults.messageDelayMs)
      : defaults.messageDelayMs
  };
}

function updateWorkspaceSettings(updates) {
  if (!updates || typeof updates !== "object" || Array.isArray(updates)) {
    throw new Error("Settings update payload must be an object.");
  }

  const current = getWorkspaceSettings();
  const next = { ...current };
  const changedEntries = [];

  if (updates.defaultCountryCode !== undefined) {
    const rawCode =
      updates.defaultCountryCode === null
        ? ""
        : String(updates.defaultCountryCode).trim();
    const digits = rawCode.replace(/\D/g, "");
    if (rawCode && (digits.length < 1 || digits.length > 4 || !/^\+?\d+$/.test(rawCode))) {
      throw new Error("Default country code must be 1 to 4 digits or empty.");
    }
    next.defaultCountryCode = digits;
    if (next.defaultCountryCode !== current.defaultCountryCode) {
      changedEntries.push(["defaultCountryCode", next.defaultCountryCode]);
    }
  }

  if (updates.defaultTestPhone !== undefined) {
    const rawPhone =
      updates.defaultTestPhone === null
        ? ""
        : String(updates.defaultTestPhone).trim();
    if (rawPhone) {
      const normalized = normalizePhoneNumber(
        rawPhone,
        next.defaultCountryCode || DEFAULT_COUNTRY_CODE
      );
      if (!normalized) {
        throw new Error("Default test phone must be 10 to 15 digits or empty.");
      }
      next.defaultTestPhone = normalized;
    } else {
      next.defaultTestPhone = "";
    }
    if (next.defaultTestPhone !== current.defaultTestPhone) {
      changedEntries.push(["defaultTestPhone", next.defaultTestPhone]);
    }
  }

  if (updates.messageDelayMs !== undefined) {
    const delay = Number(updates.messageDelayMs);
    if (!Number.isFinite(delay) || delay < MIN_DELAY_MS || delay > MAX_DELAY_MS) {
      throw new Error(
        `Message delay must be between ${MIN_DELAY_MS}ms and ${MAX_DELAY_MS}ms.`
      );
    }
    next.messageDelayMs = Math.round(delay);
    if (next.messageDelayMs !== current.messageDelayMs) {
      changedEntries.push(["messageDelayMs", String(next.messageDelayMs)]);
    }
  }

  if (changedEntries.length > 0) {
    const nowIso = new Date().toISOString();
    const writeTx = transaction((entries) => {
      for (const [key, value] of entries) {
        run(
          `
            INSERT INTO workspace_settings (key, value, updated_at)
            VALUES (?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET
              value = excluded.value,
              updated_at = excluded.updated_at
          `,
          [key, value, nowIso]
        );
      }
    });
    writeTx(changedEntries);
  }

  return next;
}

module.exports = {
  getWorkspaceSettings,
  updateWorkspaceSettings
};
