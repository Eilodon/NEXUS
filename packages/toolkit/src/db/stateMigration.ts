/**
 * NEXUS State Migration System
 * =============================
 * Ported from Fortuna Sprint 5 stateMigration.ts, adapted for NEXUS schema.
 *
 * Problem: NEXUS's SQLite schema evolves between sprints. Without migrations:
 *   - Sprint 6 added: pending_proposals, emergency_state tables
 *   - Sprint 7 added: bridge_audit table, regime_history extended columns
 *   - Sprint 9 adds: tenant_deks table (KeyVault), output_critic_log
 *   If old DB file loaded by new code → missing columns → crashes or silent data loss.
 *
 * Pattern: Versioned migration chain with linear walk.
 *   "0.0.0" → "0.1.0" → "0.2.0" → "0.3.0"
 *   Each migration is atomic (SQLite transaction).
 *   Version tracked in nexus_meta table.
 *   idempotent: running twice is safe.
 *
 * NEXUS-specific additions vs Fortuna:
 *   - regime_history columns (flash_crash_detected, timeframe)
 *   - output_critic_log table for LLM output audit trail
 *   - tenant_deks table migration (KeyVault)
 *   - dek_version tracking for rotation audit
 */

export const NEXUS_DB_VERSION = "0.3.0";

export interface DbMigration {
  fromVersion: string;
  toVersion: string;
  description: string;
  migrate: (db: import("better-sqlite3").Database) => void;
}

// ─── Migration registry ───────────────────────────────────────────────────────

const DB_MIGRATIONS: DbMigration[] = [
  {
    fromVersion: "0.0.0",
    toVersion: "0.1.0",
    description: "Initial schema — credentials, regime_history, idempotency_cache",
    migrate: (db) => {
      db.exec(`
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

        CREATE TABLE IF NOT EXISTS regime_history (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id   TEXT NOT NULL,
          symbol      TEXT NOT NULL,
          exchange    TEXT NOT NULL,
          regime      TEXT NOT NULL,
          confidence  REAL NOT NULL,
          risk_mult   REAL NOT NULL DEFAULT 1.0,
          created_at  INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_regime_symbol ON regime_history(tenant_id, symbol, created_at DESC);

        CREATE TABLE IF NOT EXISTS idempotency_cache (
          request_id  TEXT PRIMARY KEY,
          tenant_id   TEXT NOT NULL,
          tool_name   TEXT NOT NULL,
          response    TEXT NOT NULL,
          created_at  INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_idem_tenant ON idempotency_cache(tenant_id, created_at);
      `);
    },
  },

  {
    fromVersion: "0.1.0",
    toVersion: "0.2.0",
    description: "Sprint 6-7: persistence tables for safety-critical state",
    migrate: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS pending_proposals (
          id             TEXT PRIMARY KEY,
          tenant_id      TEXT NOT NULL,
          intent_json    TEXT NOT NULL,
          portfolio_json TEXT NOT NULL,
          expires_at     INTEGER NOT NULL,
          created_at     INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_pending_tenant ON pending_proposals(tenant_id, expires_at);

        CREATE TABLE IF NOT EXISTS emergency_state (
          tenant_id   TEXT PRIMARY KEY,
          is_stopped  INTEGER NOT NULL DEFAULT 0,
          reason      TEXT,
          stopped_at  INTEGER,
          resumed_at  INTEGER
        );

        CREATE TABLE IF NOT EXISTS bridge_audit (
          id               INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id        TEXT NOT NULL,
          proposal_id      TEXT NOT NULL,
          symbol           TEXT NOT NULL,
          exchange         TEXT NOT NULL,
          side             TEXT NOT NULL,
          quantity         REAL NOT NULL,
          adjusted_qty     REAL NOT NULL,
          approved         INTEGER NOT NULL,
          requires_confirm INTEGER NOT NULL,
          regime_gated     INTEGER NOT NULL,
          risk_adjusted    INTEGER NOT NULL,
          decision_reason  TEXT NOT NULL,
          blockers_json    TEXT NOT NULL,
          warnings_json    TEXT NOT NULL,
          created_at       INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_bridge_tenant ON bridge_audit(tenant_id, created_at DESC);
      `);

      // Add flash_crash_detected column to regime_history if not exists
      try {
        db.exec("ALTER TABLE regime_history ADD COLUMN flash_crash INTEGER NOT NULL DEFAULT 0;");
      } catch {
        // Column already exists — idempotent
      }
    },
  },

  {
    fromVersion: "0.2.0",
    toVersion: "0.3.0",
    description: "Sprint 9: KeyVault DEK table + OutputCritic audit log + dek_version tracking",
    migrate: (db) => {
      db.exec(`
        -- KeyVault: support both legacy keyVault (dek_encrypted BLOB) and
        -- CredentialStore (encrypted_dek/dek_hmac TEXT) envelopes during migration.
        CREATE TABLE IF NOT EXISTS tenant_deks (
          tenant_id     TEXT PRIMARY KEY,
          encrypted_dek TEXT,
          dek_hmac      TEXT,
          dek_version   INTEGER NOT NULL DEFAULT 1,
          dek_encrypted BLOB,
          created_at    INTEGER NOT NULL,
          updated_at    INTEGER,
          rotated_at    INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_tenant_deks_created ON tenant_deks(created_at);

        -- OutputCritic audit log: every LLM output validation result
        CREATE TABLE IF NOT EXISTS output_critic_log (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id   TEXT NOT NULL,
          tool_name   TEXT NOT NULL,
          critic_type TEXT NOT NULL,
          valid       INTEGER NOT NULL,
          issues_json TEXT NOT NULL DEFAULT '[]',
          model_used  TEXT,
          created_at  INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_critic_tenant ON output_critic_log(tenant_id, created_at DESC);

        -- TrustBridge-owned audit table for restart-safe decision history.
        CREATE TABLE IF NOT EXISTS bridge_audit_log (
          id               INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id        TEXT NOT NULL,
          proposal_id      TEXT NOT NULL,
          symbol           TEXT NOT NULL,
          exchange         TEXT NOT NULL,
          side             TEXT NOT NULL,
          quantity         REAL NOT NULL,
          adjusted_qty     REAL NOT NULL,
          approved         INTEGER NOT NULL,
          requires_confirm INTEGER NOT NULL,
          regime_gated     INTEGER NOT NULL,
          risk_adjusted    INTEGER NOT NULL,
          decision_reason  TEXT NOT NULL,
          blockers_json    TEXT NOT NULL DEFAULT '[]',
          warnings_json    TEXT NOT NULL DEFAULT '[]',
          created_at       INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_bridge_audit_tenant
          ON bridge_audit_log(tenant_id, created_at DESC);
      `);

      // Upgrade older tenant_deks schemas to the compatibility superset.
      for (const sql of [
        "ALTER TABLE tenant_deks ADD COLUMN encrypted_dek TEXT;",
        "ALTER TABLE tenant_deks ADD COLUMN dek_hmac TEXT;",
        "ALTER TABLE tenant_deks ADD COLUMN dek_version INTEGER NOT NULL DEFAULT 1;",
        "ALTER TABLE tenant_deks ADD COLUMN dek_encrypted BLOB;",
        "ALTER TABLE tenant_deks ADD COLUMN updated_at INTEGER;",
        "ALTER TABLE tenant_deks ADD COLUMN rotated_at INTEGER;",
      ]) {
        try { db.exec(sql); } catch { /* column already exists */ }
      }

      // Extend credentials table with DEK version tracking
      try {
        db.exec("ALTER TABLE credentials ADD COLUMN dek_version INTEGER NOT NULL DEFAULT 1;");
      } catch {
        // Already exists — idempotent
      }

      // Add timeframe column to regime_history
      try {
        db.exec("ALTER TABLE regime_history ADD COLUMN timeframe TEXT NOT NULL DEFAULT '1h';");
      } catch {
        // Already exists — idempotent
      }
    },
  },
];

// ─── nexus_meta tracking table ────────────────────────────────────────────────

function ensureMetaTable(db: import("better-sqlite3").Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS nexus_meta (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
}

function getCurrentDbVersion(db: import("better-sqlite3").Database): string {
  ensureMetaTable(db);
  const row = db
    .prepare("SELECT value FROM nexus_meta WHERE key = 'db_version'")
    .get() as { value: string } | undefined;
  return row?.value ?? "0.0.0";
}

function setDbVersion(db: import("better-sqlite3").Database, version: string): void {
  db.prepare("INSERT OR REPLACE INTO nexus_meta (key, value) VALUES ('db_version', ?)")
    .run(version);
}

// ─── Migration runner ─────────────────────────────────────────────────────────

function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function getMigrationPath(from: string, to: string): DbMigration[] {
  const path: DbMigration[] = [];
  let current = from;
  while (compareVersions(current, to) < 0) {
    const next = DB_MIGRATIONS.find(m => m.fromVersion === current);
    if (!next) break;
    path.push(next);
    current = next.toVersion;
  }
  return path;
}

/**
 * Run all pending migrations for the given SQLite database.
 * Safe to call on every startup — idempotent if already up to date.
 * Each migration runs in its own transaction for atomicity.
 *
 * @returns { migrated: number } — number of migrations applied
 */
export function runMigrations(
  db: import("better-sqlite3").Database,
  targetVersion: string = NEXUS_DB_VERSION
): { migrated: number; fromVersion: string; toVersion: string } {
  const fromVersion = getCurrentDbVersion(db);

  if (compareVersions(fromVersion, targetVersion) >= 0) {
    return { migrated: 0, fromVersion, toVersion: fromVersion };
  }

  const path = getMigrationPath(fromVersion, targetVersion);
  if (path.length === 0) {
    console.warn(`[NEXUS:Migration] No migration path from ${fromVersion} to ${targetVersion}`);
    return { migrated: 0, fromVersion, toVersion: fromVersion };
  }

  let applied = 0;
  for (const migration of path) {
    console.error(`[NEXUS:Migration] Applying ${migration.fromVersion} → ${migration.toVersion}: ${migration.description}`);
    const runMigration = db.transaction(() => {
      migration.migrate(db);
      setDbVersion(db, migration.toVersion);
    });
    runMigration();
    applied++;
  }

  const toVersion = getCurrentDbVersion(db);
  console.error(`[NEXUS:Migration] Complete: ${fromVersion} → ${toVersion} (${applied} migrations applied)`);
  return { migrated: applied, fromVersion, toVersion };
}

export function needsMigration(
  db: import("better-sqlite3").Database,
  targetVersion: string = NEXUS_DB_VERSION
): boolean {
  const current = getCurrentDbVersion(db);
  return compareVersions(current, targetVersion) < 0;
}

export function getDbVersion(db: import("better-sqlite3").Database): string {
  return getCurrentDbVersion(db);
}
