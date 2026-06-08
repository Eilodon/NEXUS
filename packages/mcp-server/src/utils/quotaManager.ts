/**
 * NEXUS QuotaManager — Daily Per-Tenant Order Quota
 * ==================================================
 * Ported from Fortuna Sprint 5 quota.ts with SQLite persistence added.
 *
 * Problem: Trust Bridge has maxDailyOrders limit but it resets on restart
 * because it's tracked in-memory via regime_history log scan.
 * After MCP server restart, daily order count is lost → quota bypassed.
 *
 * Fix: QuotaManager with SQLite persistence:
 *   - Primary: SQLite nexus_daily_quota table (survives restart)
 *   - Fallback: in-memory Map (if DB unavailable — degrades gracefully)
 *   - Auto-purge stale entries (yesterday's data)
 *   - Memory-bounded: cap at 10,000 entries across all tenants
 *
 * Tiers:
 *   free:       50 orders/day
 *   standard:   200 orders/day
 *   pro:        500 orders/day
 *   enterprise: unlimited (999,999)
 */

export interface QuotaResult {
  allowed: boolean;
  used: number;
  remaining: number;
  resetAt: Date;
}

export type QuotaTier = "free" | "standard" | "pro" | "enterprise";

export const QUOTA_LIMITS: Record<QuotaTier, number> = {
  free:       50,
  standard:   200,
  pro:        500,
  enterprise: 999_999,
};

export class QuotaManager {
  // In-memory store: "tenantId:YYYY-MM-DD" → count
  private readonly memory = new Map<string, { count: number; date: string }>();
  private readonly dailyLimit: number;
  private db: import("better-sqlite3").Database | null = null;

  constructor(dailyLimit: number = 200) {
    this.dailyLimit = dailyLimit;
  }

  /** Inject SQLite DB for persistence. Call after initDatabase() in startup. */
  injectDb(db: import("better-sqlite3").Database): void {
    this.db = db;
    this.ensureTable();
  }

  private ensureTable(): void {
    this.db?.exec(`
      CREATE TABLE IF NOT EXISTS nexus_daily_quota (
        tenant_id  TEXT NOT NULL,
        date_key   TEXT NOT NULL,
        count      INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (tenant_id, date_key)
      );
      CREATE INDEX IF NOT EXISTS idx_quota_date ON nexus_daily_quota(date_key);
    `);
  }

  private dateKey(): string {
    return new Date().toISOString().split("T")[0]; // "2025-01-15"
  }

  private resetAt(): Date {
    const t = new Date();
    t.setDate(t.getDate() + 1);
    t.setHours(0, 0, 0, 0);
    return t;
  }

  check(tenantId: string): QuotaResult {
    const today = this.dateKey();
    const used = this.getCount(tenantId, today);
    const allowed = used < this.dailyLimit;
    const remaining = Math.max(0, this.dailyLimit - used - (allowed ? 1 : 0));

    if (allowed) {
      this.increment(tenantId, today);
    }

    return { allowed, used: used + (allowed ? 1 : 0), remaining, resetAt: this.resetAt() };
  }

  getUsage(tenantId: string): number {
    return this.getCount(tenantId, this.dateKey());
  }

  reset(tenantId: string): void {
    const today = this.dateKey();
    const memKey = `${tenantId}:${today}`;
    this.memory.delete(memKey);
    this.db?.prepare("DELETE FROM nexus_daily_quota WHERE tenant_id = ? AND date_key = ?").run(tenantId, today);
  }

  // ─── Persistence helpers ───────────────────────────────────────────────────

  private getCount(tenantId: string, date: string): number {
    // Try SQLite first
    if (this.db) {
      try {
        this.pruneStaleSqlite(date);
        const row = this.db
          .prepare("SELECT count FROM nexus_daily_quota WHERE tenant_id = ? AND date_key = ?")
          .get(tenantId, date) as { count: number } | undefined;
        return row?.count ?? 0;
      } catch { /* fallback to memory */ }
    }

    // In-memory fallback
    const key = `${tenantId}:${date}`;
    return this.memory.get(key)?.count ?? 0;
  }

  private increment(tenantId: string, date: string): void {
    // SQLite
    if (this.db) {
      try {
        this.db.prepare(`
          INSERT INTO nexus_daily_quota (tenant_id, date_key, count, updated_at)
          VALUES (?, ?, 1, ?)
          ON CONFLICT(tenant_id, date_key) DO UPDATE SET count = count + 1, updated_at = excluded.updated_at
        `).run(tenantId, date, Date.now());
        return;
      } catch { /* fallback */ }
    }

    // In-memory fallback
    const key = `${tenantId}:${date}`;
    if (this.memory.size > 10_000) {
      // Safety valve: purge entries not from today
      for (const k of this.memory.keys()) {
        if (!k.endsWith(`:${date}`)) this.memory.delete(k);
      }
    }
    const entry = this.memory.get(key) ?? { count: 0, date };
    entry.count++;
    this.memory.set(key, entry);
  }

  private pruneStaleSqlite(today: string): void {
    try {
      this.db?.prepare("DELETE FROM nexus_daily_quota WHERE date_key < ?").run(today);
    } catch { /* best-effort */ }
  }
}

export function createQuotaManager(tier: QuotaTier = "standard"): QuotaManager {
  return new QuotaManager(QUOTA_LIMITS[tier]);
}

export function parseQuotaTier(): QuotaTier {
  const tier = process.env.NEXUS_QUOTA_TIER as QuotaTier;
  return QUOTA_LIMITS[tier] ? tier : "standard";
}
