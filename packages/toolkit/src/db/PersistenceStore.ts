/**
 * PersistenceStore — SQLite persistence for safety-critical state
 *
 * Fix #5: pendingProposals persisted across MCP server restarts
 * BS-Emergency: emergency stop state persisted — guaranteed not lost on crash
 *
 * Both are safety-critical: a lost pending proposal = missed trade.
 * A lost emergency stop = autonomous trading resumes unexpectedly.
 */

import { getDatabase } from "./Database.js";

// ─── Schema ───────────────────────────────────────────────────────────────────

export function ensurePersistenceTables(): void {
  getDatabase().exec(`
    -- Fix #5: Pending proposals survive MCP server restart
    CREATE TABLE IF NOT EXISTS pending_proposals (
      id           TEXT PRIMARY KEY,
      tenant_id    TEXT NOT NULL,
      intent_json  TEXT NOT NULL,
      portfolio_json TEXT NOT NULL,
      expires_at   INTEGER NOT NULL,
      created_at   INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pending_tenant
      ON pending_proposals(tenant_id, expires_at);

    -- BS-Emergency: Emergency stop state is persisted immediately
    CREATE TABLE IF NOT EXISTS emergency_state (
      tenant_id    TEXT PRIMARY KEY,
      is_stopped   INTEGER NOT NULL DEFAULT 0,
      reason       TEXT,
      stopped_at   INTEGER,
      resumed_at   INTEGER
    );
  `);
}

// ─── Pending Proposals ────────────────────────────────────────────────────────

export interface PersistedProposal {
  id: string;
  tenantId: string;
  intent: Record<string, unknown>;
  portfolio: Record<string, unknown>;
  expiresAt: number;
}

export function savePendingProposal(proposal: PersistedProposal): void {
  ensurePersistenceTables();
  getDatabase()
    .prepare(`
      INSERT OR REPLACE INTO pending_proposals
        (id, tenant_id, intent_json, portfolio_json, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `)
    .run(
      proposal.id, proposal.tenantId,
      JSON.stringify(proposal.intent),
      JSON.stringify(proposal.portfolio),
      proposal.expiresAt, Date.now()
    );
}

export function loadPendingProposals(tenantId: string): PersistedProposal[] {
  ensurePersistenceTables();
  // Prune expired entries on load
  getDatabase()
    .prepare("DELETE FROM pending_proposals WHERE expires_at < ? AND tenant_id = ?")
    .run(Date.now(), tenantId);

  const rows = getDatabase()
    .prepare("SELECT * FROM pending_proposals WHERE tenant_id = ? AND expires_at > ? ORDER BY created_at ASC")
    .all(tenantId, Date.now()) as Array<{
      id: string; tenant_id: string; intent_json: string;
      portfolio_json: string; expires_at: number;
    }>;

  return rows.map(r => ({
    id: r.id,
    tenantId: r.tenant_id,
    intent: JSON.parse(r.intent_json) as Record<string, unknown>,
    portfolio: JSON.parse(r.portfolio_json) as Record<string, unknown>,
    expiresAt: r.expires_at,
  }));
}

export function deletePendingProposal(id: string, tenantId: string): boolean {
  ensurePersistenceTables();
  const result = getDatabase()
    .prepare("DELETE FROM pending_proposals WHERE id = ? AND tenant_id = ?")
    .run(id, tenantId);
  return (result.changes as number) > 0;
}

export function prunePendingProposals(tenantId: string): number {
  ensurePersistenceTables();
  const result = getDatabase()
    .prepare("DELETE FROM pending_proposals WHERE expires_at < ? AND tenant_id = ?")
    .run(Date.now(), tenantId);
  return result.changes as number;
}

// ─── Emergency Stop State ─────────────────────────────────────────────────────

export interface EmergencyState {
  tenantId: string;
  isStopped: boolean;
  reason?: string;
  stoppedAt?: number;
}

/**
 * BS-Emergency: Persist emergency stop immediately — guaranteed not lost on crash.
 * Called by TrustBridge.emergencyStop() before returning.
 */
export function persistEmergencyStop(tenantId: string, reason: string): void {
  ensurePersistenceTables();
  getDatabase()
    .prepare(`
      INSERT INTO emergency_state (tenant_id, is_stopped, reason, stopped_at)
      VALUES (?, 1, ?, ?)
      ON CONFLICT(tenant_id) DO UPDATE SET
        is_stopped = 1, reason = excluded.reason, stopped_at = excluded.stopped_at
    `)
    .run(tenantId, reason, Date.now());
}

export function clearEmergencyStop(tenantId: string): void {
  ensurePersistenceTables();
  getDatabase()
    .prepare(`
      UPDATE emergency_state SET is_stopped = 0, resumed_at = ? WHERE tenant_id = ?
    `)
    .run(Date.now(), tenantId);
}

export function loadEmergencyState(tenantId: string): EmergencyState {
  ensurePersistenceTables();
  const row = getDatabase()
    .prepare("SELECT * FROM emergency_state WHERE tenant_id = ?")
    .get(tenantId) as { is_stopped: number; reason: string | null; stopped_at: number | null } | undefined;

  if (!row) return { tenantId, isStopped: false };
  return {
    tenantId,
    isStopped: row.is_stopped === 1,
    reason: row.reason ?? undefined,
    stoppedAt: row.stopped_at ?? undefined,
  };
}

// ─── Bridge Audit Log Persistence ────────────────────────────────────────────

/**
 * Fix #11: Persist TrustBridge audit decisions to SQLite.
 * Called by bridge.evaluate() after every decision.
 */
export interface PersistedBridgeDecision {
  tenantId: string;
  proposalId: string;
  symbol: string;
  exchange: string;
  side: string;
  quantity: number;
  adjustedQuantity: number;
  approved: boolean;
  requiresHumanConfirm: boolean;
  regimeGated: boolean;
  riskAdjusted: boolean;
  decisionReason: string;
  blockers: string[];
  warnings: string[];
  createdAt: number;
}

export function ensureBridgeAuditTable(): void {
  getDatabase().exec(`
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
    CREATE INDEX IF NOT EXISTS idx_bridge_tenant
      ON bridge_audit(tenant_id, created_at DESC);
  `);
}

export function persistBridgeDecision(decision: PersistedBridgeDecision): void {
  try {
    ensureBridgeAuditTable();
    getDatabase()
      .prepare(`
        INSERT INTO bridge_audit
          (tenant_id, proposal_id, symbol, exchange, side, quantity, adjusted_qty,
           approved, requires_confirm, regime_gated, risk_adjusted, decision_reason,
           blockers_json, warnings_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        decision.tenantId, decision.proposalId, decision.symbol, decision.exchange,
        decision.side, decision.quantity, decision.adjustedQuantity,
        decision.approved ? 1 : 0, decision.requiresHumanConfirm ? 1 : 0,
        decision.regimeGated ? 1 : 0, decision.riskAdjusted ? 1 : 0,
        decision.decisionReason,
        JSON.stringify(decision.blockers), JSON.stringify(decision.warnings),
        decision.createdAt ?? Date.now()
      );
  } catch {
    // best-effort — never fail a trade decision for audit logging
  }
}

export function loadBridgeAudit(tenantId: string, limit = 50): PersistedBridgeDecision[] {
  try {
    ensureBridgeAuditTable();
    const rows = getDatabase()
      .prepare("SELECT * FROM bridge_audit WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?")
      .all(tenantId, limit) as Array<Record<string, unknown>>;

    return rows.map(r => ({
      tenantId: r.tenant_id as string,
      proposalId: r.proposal_id as string,
      symbol: r.symbol as string,
      exchange: r.exchange as string,
      side: r.side as string,
      quantity: r.quantity as number,
      adjustedQuantity: r.adjusted_qty as number,
      approved: r.approved === 1,
      requiresHumanConfirm: r.requires_confirm === 1,
      regimeGated: r.regime_gated === 1,
      riskAdjusted: r.risk_adjusted === 1,
      decisionReason: r.decision_reason as string,
      blockers: JSON.parse(r.blockers_json as string) as string[],
      warnings: JSON.parse(r.warnings_json as string) as string[],
      createdAt: r.created_at as number,
    }));
  } catch {
    return [];
  }
}
