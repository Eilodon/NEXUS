import { getDatabase } from "./Database.js";
import type { AuditEntry } from "../types.js";

function newId(): string {
  return `aud_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export function logAudit(entry: Omit<AuditEntry, "id" | "createdAt">): AuditEntry {
  const full: AuditEntry = { ...entry, id: newId(), createdAt: Date.now() };
  getDatabase()
    .prepare(
      "INSERT INTO audit_log (id, action, actor, exchange, symbol, details, result, tenant_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    )
    .run(
      full.id, full.action, full.actor,
      full.exchange ?? null, full.symbol ?? null,
      JSON.stringify(full.details), full.result,
      full.tenantId, full.createdAt
    );
  return full;
}

export function getAuditLog(
  tenantId: string,
  opts: { limit?: number; action?: string; since?: number } = {}
): AuditEntry[] {
  const { limit = 50, action, since = 0 } = opts;
  const rows = action
    ? getDatabase()
        .prepare("SELECT * FROM audit_log WHERE tenant_id=? AND action=? AND created_at>? ORDER BY created_at DESC LIMIT ?")
        .all(tenantId, action, since, limit)
    : getDatabase()
        .prepare("SELECT * FROM audit_log WHERE tenant_id=? AND created_at>? ORDER BY created_at DESC LIMIT ?")
        .all(tenantId, since, limit);

  return (rows as Record<string, unknown>[]).map((r) => ({
    id: r.id as string, action: r.action as string,
    actor: r.actor as AuditEntry["actor"],
    exchange: r.exchange as AuditEntry["exchange"],
    symbol: r.symbol as string | undefined,
    details: JSON.parse(r.details as string),
    result: r.result as AuditEntry["result"],
    tenantId: r.tenant_id as string,
    createdAt: r.created_at as number,
  }));
}
