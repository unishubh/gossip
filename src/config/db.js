const path = require("path");
const Database = require("better-sqlite3");
const { dataDirectory, ensureDataDirectory } = require("./paths");

ensureDataDirectory();
const databasePath = path.join(dataDirectory, "gossip.db");

const db = new Database(databasePath);

db.pragma("journal_mode = WAL");
db.pragma("busy_timeout = 5000");
db.pragma("foreign_keys = ON");

console.log(`SQLite connected: ${databasePath}`);

module.exports = db;
