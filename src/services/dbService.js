const db = require("../config/db");

function run(query, params = []) {
  try {
    const result = db.prepare(query).run(params);

    return {
      lastInsertRowid: result.lastInsertRowid,
      changes: result.changes
    };
  } catch (error) {
    console.error("SQLite run error:", error.stack || error, { query, params });
    throw error;
  }
}

function get(query, params = []) {
  try {
    return db.prepare(query).get(params) || null;
  } catch (error) {
    console.error("SQLite get error:", error.stack || error, { query, params });
    throw error;
  }
}

function all(query, params = []) {
  try {
    return db.prepare(query).all(params) || [];
  } catch (error) {
    console.error("SQLite all error:", error.stack || error, { query, params });
    throw error;
  }
}

function transaction(fn) {
  return db.transaction(fn);
}

function initDatabase() {
  const runMigration = transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS campaigns (
        id TEXT PRIMARY KEY,
        template_name TEXT,
        status TEXT,
        total INTEGER,
        queued INTEGER DEFAULT 0,
        sent INTEGER DEFAULT 0,
        delivered INTEGER DEFAULT 0,
        failed INTEGER DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        campaign_id TEXT,
        phone TEXT,
        status TEXT,
        retry_count INTEGER DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (campaign_id) REFERENCES campaigns(id)
      );

      CREATE TABLE IF NOT EXISTS message_status_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        message_id TEXT,
        status TEXT,
        recipient_id TEXT,
        raw_payload TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (message_id) REFERENCES messages(id)
      );

      CREATE TABLE IF NOT EXISTS leads (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT,
        phone TEXT,
        trigger_message TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS campaign_recipients (
        id TEXT PRIMARY KEY,
        campaign_id TEXT NOT NULL,
        template_name TEXT,
        language_code TEXT,
        phone TEXT,
        params TEXT,
        status TEXT,
        message_id TEXT,
        retry_count INTEGER DEFAULT 0,
        error_reason TEXT,
        campaign_created_at DATETIME,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (campaign_id) REFERENCES campaigns(id)
      );

      CREATE INDEX IF NOT EXISTS idx_campaign_recipients_campaign_id
        ON campaign_recipients(campaign_id);
      CREATE INDEX IF NOT EXISTS idx_campaign_recipients_message_id
        ON campaign_recipients(message_id);
      CREATE INDEX IF NOT EXISTS idx_campaign_recipients_campaign_status
        ON campaign_recipients(campaign_id, status);
      CREATE INDEX IF NOT EXISTS idx_messages_campaign_id
        ON messages(campaign_id);
      CREATE INDEX IF NOT EXISTS idx_message_status_events_message_id
        ON message_status_events(message_id);

      CREATE TABLE IF NOT EXISTS audiences (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        total_contacts INTEGER DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS audience_contacts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        audience_id TEXT NOT NULL,
        phone TEXT NOT NULL,
        params TEXT DEFAULT '[]',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (audience_id) REFERENCES audiences(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_audience_contacts_audience_id
        ON audience_contacts(audience_id);

      CREATE TABLE IF NOT EXISTS workspace_settings (
        key TEXT PRIMARY KEY,
        value TEXT,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
    `);

    ensureColumnExists("campaigns", "queued", "INTEGER DEFAULT 0");
    ensureColumnExists("campaigns", "language_code", "TEXT DEFAULT 'en_US'");
    ensureColumnExists("campaigns", "parameter_format", "TEXT DEFAULT 'POSITIONAL'");
    ensureColumnExists("campaigns", "param_names", "TEXT DEFAULT '[]'");
    ensureColumnExists("campaigns", "header_config", "TEXT DEFAULT NULL");
    ensureColumnExists("campaigns", "button_config", "TEXT DEFAULT NULL");
    ensureColumnExists("campaigns", "audience_id", "TEXT REFERENCES audiences(id) ON DELETE SET NULL");
    ensureColumnExists("campaigns", "scheduled_at", "DATETIME DEFAULT NULL");
    ensureColumnExists("campaigns", "updated_at", "DATETIME DEFAULT NULL");

    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_campaigns_status_scheduled
        ON campaigns(status, scheduled_at);
    `);
  });

  try {
    runMigration();
  } catch (error) {
    console.error("Database initialization error:", error.stack || error);
    throw error;
  }
}

const VALID_IDENTIFIER_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

function ensureColumnExists(tableName, columnName, definition) {
  if (!VALID_IDENTIFIER_RE.test(tableName) || !VALID_IDENTIFIER_RE.test(columnName)) {
    throw new Error(`Invalid SQL identifier: ${tableName}.${columnName}`);
  }

  try {
    const columns = all(`PRAGMA table_info(${tableName})`);
    const exists = columns.some((column) => column.name === columnName);

    if (!exists) {
      run(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definition}`);
    }
  } catch (error) {
    console.error("SQLite schema check error:", error.stack || error, {
      tableName,
      columnName
    });
    throw error;
  }
}

module.exports = {
  run,
  get,
  all,
  transaction,
  initDatabase
};
