import { Database } from "better-sqlite3";
import * as crypto from "crypto";

export type KeyScope = "read" | "trade" | "admin" | "internal";

export class AuthRegistry {
  constructor(private db: Database) {}

  initTables() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS api_keys (
        key_id TEXT PRIMARY KEY,
        key_hash TEXT NOT NULL UNIQUE,
        tenant_id TEXT NOT NULL,
        actor TEXT NOT NULL,
        scope TEXT NOT NULL CHECK(scope IN ('read','trade','admin','internal')),
        status TEXT NOT NULL CHECK(status IN ('active','revoked')),
        expires_at INTEGER,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_api_keys_tenant ON api_keys(tenant_id);
    `);
  }

  private hashKey(raw: string): string {
    const pepper = process.env.NEXUS_SERVER_PEPPER;
    if (!pepper && process.env.NODE_ENV === "production") {
      throw new Error("FATAL: NEXUS_SERVER_PEPPER is required in production");
    }
    return crypto.createHmac("sha256", pepper || "dev_pepper").update(raw).digest("hex");
  }

  createKey(tenantId: string, actor: string, scope: KeyScope) {
    const keyId = crypto.randomUUID();
    const rawKey = `nexus_live_${keyId.substring(0,8)}_${crypto.randomBytes(32).toString("hex")}`;
    const hash = this.hashKey(rawKey);
    const stmt = this.db.prepare(`
      INSERT INTO api_keys (key_id, key_hash, tenant_id, actor, scope, status, created_at)
      VALUES (?, ?, ?, ?, ?, 'active', ?)
    `);
    stmt.run(keyId, hash, tenantId, actor, scope, Date.now());
    return { keyId, rawKey };
  }

  verifyKey(rawKey: string) {
    const hash = this.hashKey(rawKey);
    const now = Date.now();
    // T4 fix: include expires_at check — expired keys are rejected
    const stmt = this.db.prepare(
      "SELECT key_id, tenant_id, scope, actor FROM api_keys WHERE key_hash = ? AND status = 'active' AND (expires_at IS NULL OR expires_at > ?)"
    );
    const row = stmt.get(hash, now) as any;
    if (row) {
      this.db.prepare("UPDATE api_keys SET last_used_at = ? WHERE key_id = ?").run(now, row.key_id);
      return { keyId: row.key_id as string, tenantId: row.tenant_id as string, scope: row.scope as KeyScope, actor: row.actor as string };
    }
    return null;
  }

  getMaskedKey(rawKey: string) {
    return rawKey.length > 8 ? `${rawKey.substring(0, 4)}...${rawKey.slice(-4)}` : "***";
  }
}
