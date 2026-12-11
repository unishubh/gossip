const { randomUUID } = require("crypto");
const { all, get, run, transaction } = require("./dbService");
const { normalizePhoneNumber } = require("../utils/phone");
const { getWorkspaceSettings } = require("./settingsService");

function safeParseParams(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [String(raw)];
  } catch (e) {
    return [String(raw)];
  }
}

function mapAudienceRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    totalContacts: row.total_contacts || 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at || row.created_at
  };
}

function listAudiences() {
  const rows = all(
    `
      SELECT id, name, total_contacts, created_at, updated_at
      FROM audiences
      ORDER BY datetime(created_at) DESC, id DESC
    `
  );
  return rows.map(mapAudienceRow);
}

function getAudienceById(id) {
  if (!id || typeof id !== "string") return null;
  const row = get(
    "SELECT id, name, total_contacts, created_at, updated_at FROM audiences WHERE id = ?",
    [id]
  );
  if (!row) return null;

  const contacts = all(
    `
      SELECT id, phone, params, created_at
      FROM audience_contacts
      WHERE audience_id = ?
      ORDER BY id ASC
    `,
    [id]
  ).map((c) => ({
    id: c.id,
    phone: c.phone,
    params: safeParseParams(c.params),
    createdAt: c.created_at
  }));

  return {
    ...mapAudienceRow(row),
    contacts
  };
}

function createAudience({ name, contacts = [], defaultCountryCode } = {}) {
  const cleanName = typeof name === "string" ? name.trim() : "";
  if (!cleanName) {
    throw new Error("Audience name is required");
  }
  if (!Array.isArray(contacts) || contacts.length === 0) {
    throw new Error("Audience must contain at least one valid contact");
  }

  const resolvedCountryCode =
    defaultCountryCode || getWorkspaceSettings().defaultCountryCode;
  const normalizedContacts = contacts.map((contact, idx) => {
    if (!contact || typeof contact !== "object") {
      throw new Error(`Invalid contact entry at index ${idx}`);
    }
    const normalizedPhone = normalizePhoneNumber(
      contact.phone,
      resolvedCountryCode
    );
    if (!normalizedPhone) {
      throw new Error(`Invalid phone number at contact #${idx + 1}`);
    }
    const cleanParams = Array.isArray(contact.params)
      ? contact.params.map((p) => (p === undefined || p === null ? "" : String(p)))
      : [];
    return {
      phone: normalizedPhone,
      params: cleanParams
    };
  });

  const id = randomUUID();
  const nowIso = new Date().toISOString();

  const tx = transaction(() => {
    run(
      `
        INSERT INTO audiences (id, name, total_contacts, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?)
      `,
      [id, cleanName, normalizedContacts.length, nowIso, nowIso]
    );

    for (const contact of normalizedContacts) {
      run(
        `
          INSERT INTO audience_contacts (audience_id, phone, params, created_at)
          VALUES (?, ?, ?, ?)
        `,
        [id, contact.phone, JSON.stringify(contact.params), nowIso]
      );
    }
  });

  tx();
  return getAudienceById(id);
}

function deleteAudienceById(id) {
  if (!id || typeof id !== "string") return false;
  const res = run("DELETE FROM audiences WHERE id = ?", [id]);
  return res.changes > 0;
}

module.exports = {
  listAudiences,
  getAudienceById,
  createAudience,
  deleteAudienceById
};
