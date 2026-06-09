/**
 * Database — SQLite wrapper using better-sqlite3
 * Synchronous API is fine for our use case: we're not a web server,
 * we're an MCP server making serial tool calls.
 */

import Database from "better-sqlite3";
import path from "path";
import fs from "fs";

let _db: Database.Database | null = null;

const SCHEMA = `
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS events (
    id          TEXT PRIMARY KEY,
    type        TEXT NOT NULL,
    tenant_id   TEXT NOT NULL,
    payload     TEXT NOT NULL,
    created_at  INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_events_tenant ON events(tenant_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_events_type   ON events(type, created_at DESC);

  CREATE TABLE IF NOT EXISTS audit_log (
    id          TEXT PRIMARY KEY,
    action      TEXT NOT NULL,
    actor       TEXT NOT NULL,
    exchange    TEXT,
    symbol      TEXT,
    details     TEXT NOT NULL,
    result      TEXT NOT NULL,
    tenant_id   TEXT NOT NULL,
    created_at  INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_audit_tenant ON audit_log(tenant_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS credentials (
    exchange        TEXT NOT NULL,
    tenant_id       TEXT NOT NULL,
    encrypted_key   TEXT NOT NULL,
    encrypted_secret TEXT NOT NULL,
    label           TEXT,
    oauth_access    TEXT,
    oauth_refresh   TEXT,
    oauth_expiry    INTEGER,
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL,
    PRIMARY KEY (exchange, tenant_id)
  );

  CREATE TABLE IF NOT EXISTS snapshots (
    id          TEXT PRIMARY KEY,
    tenant_id   TEXT NOT NULL,
    label       TEXT NOT NULL,
    state_json  TEXT NOT NULL,
    created_at  INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_snapshots_tenant ON snapshots(tenant_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS regime_history (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id   TEXT NOT NULL,
    symbol      TEXT NOT NULL,
    exchange    TEXT NOT NULL,
    regime      TEXT NOT NULL,
    confidence  REAL NOT NULL,
    risk_mult   REAL NOT NULL,
    created_at  INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_regime_symbol ON regime_history(tenant_id, symbol, created_at DESC);

  CREATE TABLE IF NOT EXISTS safety_state (
    tenant_id         TEXT PRIMARY KEY,
    emergency_stopped INTEGER NOT NULL DEFAULT 0,
    reason            TEXT,
    stopped_by        TEXT,
    stopped_at        INTEGER,
    cleared_by        TEXT,
    cleared_at        INTEGER,
    clear_reason      TEXT,
    updated_at        INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS safety_events (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id      TEXT NOT NULL,
    event_type     TEXT NOT NULL,
    actor          TEXT NOT NULL,
    reason         TEXT NOT NULL,
    created_at     INTEGER NOT NULL,
    metadata_json  TEXT NOT NULL DEFAULT '{}'
  );
  CREATE INDEX IF NOT EXISTS idx_safety_events_tenant ON safety_events(tenant_id, created_at DESC);
`;

export function initDatabase(dbPath?: string): Database.Database {
  const p = dbPath ?? process.env.NEXUS_DB_PATH ?? "/tmp/nexus/nexus.db";
  const dir = path.dirname(p);

  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new Database(p);
  db.exec(SCHEMA);
  _db = db;
  return db;
}

export function getDatabase(): Database.Database {
  if (!_db) {
    return initDatabase();
  }
  return _db;
}

export function closeDatabase(): void {
  if (_db) {
    _db.close();
    _db = null;
  }
}
