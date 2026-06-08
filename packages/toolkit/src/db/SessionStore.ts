/**
 * NEXUS SessionStore — Per-Tenant Session Lifecycle
 * ==================================================
 * Ported from Fortuna Sprint 5 SessionStore.ts.
 *
 * Tracks active MCP sessions per tenant with:
 *   - TTL-based expiry
 *   - Device fingerprint for concurrent session detection
 *   - Tier-based session limits (free: 1, pro: 3, enterprise: unlimited)
 *   - SQLite-backed for persistence across restarts
 *
 * Used by HTTP transport to detect concurrent sessions from multiple
 * devices and enforce per-tier limits.
 */

import { randomBytes, createHash } from "crypto";
import type * as BetterSqlite3 from "better-sqlite3";

export interface Session {
  id: string;
  tenantId: string;
  apiKeyHash: string;
  deviceFingerprint?: string;
  ipAddress?: string;
  userAgent?: string;
  startedAt: number;
  lastActiveAt: number;
  expiresAt: number;
  isActive: boolean;
}

export type SessionTier = "free" | "pro" | "enterprise";

const SESSION_LIMITS: Record<SessionTier, { maxSessions: number; maxInactiveMinutes: number }> = {
  free:       { maxSessions: 1,   maxInactiveMinutes: 60  },
  pro:        { maxSessions: 3,   maxInactiveMinutes: 120 },
  enterprise: { maxSessions: 999, maxInactiveMinutes: 480 },
};

function ensureTable(db: BetterSqlite3.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      id                 TEXT PRIMARY KEY,
      tenant_id          TEXT NOT NULL,
      api_key_hash       TEXT NOT NULL,
      device_fingerprint TEXT,
      ip_address         TEXT,
      user_agent         TEXT,
      started_at         INTEGER NOT NULL,
      last_active_at     INTEGER NOT NULL,
      expires_at         INTEGER NOT NULL,
      is_active          INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_tenant ON sessions(tenant_id, is_active);
    CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);
  `);
}

export class SessionStore {
  constructor(private readonly db: BetterSqlite3.Database) {
    ensureTable(db);
  }

  create(
    tenantId: string,
    apiKey: string,
    opts?: { deviceFingerprint?: string; ipAddress?: string; userAgent?: string; ttlMinutes?: number }
  ): Session {
    const now = Date.now();
    const ttl = (opts?.ttlMinutes ?? 1440) * 60_000; // default 24h
    const session: Session = {
      id: randomBytes(16).toString("hex"),
      tenantId,
      apiKeyHash: createHash("sha256").update(apiKey).digest("hex"),
      deviceFingerprint: opts?.deviceFingerprint,
      ipAddress: opts?.ipAddress,
      userAgent: opts?.userAgent,
      startedAt: now,
      lastActiveAt: now,
      expiresAt: now + ttl,
      isActive: true,
    };

    this.db.prepare(`
      INSERT INTO sessions (id, tenant_id, api_key_hash, device_fingerprint, ip_address, user_agent,
        started_at, last_active_at, expires_at, is_active)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `).run(
      session.id, tenantId, session.apiKeyHash,
      session.deviceFingerprint ?? null, session.ipAddress ?? null, session.userAgent ?? null,
      now, now, session.expiresAt
    );

    return session;
  }

  touch(sessionId: string): void {
    this.db.prepare("UPDATE sessions SET last_active_at = ? WHERE id = ? AND is_active = 1")
      .run(Date.now(), sessionId);
  }

  revoke(sessionId: string): void {
    this.db.prepare("UPDATE sessions SET is_active = 0 WHERE id = ?").run(sessionId);
  }

  revokeAll(tenantId: string): number {
    const r = this.db.prepare("UPDATE sessions SET is_active = 0 WHERE tenant_id = ?").run(tenantId);
    return r.changes as number;
  }

  getActive(tenantId: string): Session[] {
    this.pruneExpired();
    return (this.db
      .prepare("SELECT * FROM sessions WHERE tenant_id = ? AND is_active = 1 AND expires_at > ?")
      .all(tenantId, Date.now()) as Array<Record<string, unknown>>)
      .map(this.rowToSession);
  }

  /** Check and enforce session limits per tier. Returns error message if over limit. */
  enforceLimit(tenantId: string, tier: SessionTier = "free"): string | null {
    const active = this.getActive(tenantId);
    const limits = SESSION_LIMITS[tier];

    // Prune inactive sessions first
    const now = Date.now();
    for (const s of active) {
      if (now - s.lastActiveAt > limits.maxInactiveMinutes * 60_000) {
        this.revoke(s.id);
      }
    }

    const stillActive = this.getActive(tenantId);
    if (stillActive.length >= limits.maxSessions) {
      return `Session limit reached for '${tier}' tier (max ${limits.maxSessions}). Revoke an existing session or upgrade.`;
    }
    return null;
  }

  pruneExpired(): number {
    const r = this.db.prepare("UPDATE sessions SET is_active = 0 WHERE expires_at < ?").run(Date.now());
    return r.changes as number;
  }

  private rowToSession(row: Record<string, unknown>): Session {
    return {
      id: row.id as string,
      tenantId: row.tenant_id as string,
      apiKeyHash: row.api_key_hash as string,
      deviceFingerprint: (row.device_fingerprint as string) ?? undefined,
      ipAddress: (row.ip_address as string) ?? undefined,
      userAgent: (row.user_agent as string) ?? undefined,
      startedAt: row.started_at as number,
      lastActiveAt: row.last_active_at as number,
      expiresAt: row.expires_at as number,
      isActive: row.is_active === 1,
    };
  }
}
