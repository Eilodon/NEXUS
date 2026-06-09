import type { Database } from "better-sqlite3";

export interface SafetyState {
  emergencyStopped: boolean;
  reason?: string;
  stoppedBy?: string;
  clearedBy?: string;
}

export class SafetyStateService {
  constructor(private db: Database) {}

  /** T7: Initialize both safety_state and safety_events audit trail tables */
  initTables(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS safety_state (
        tenant_id      TEXT PRIMARY KEY,
        emergency_stopped INTEGER NOT NULL DEFAULT 0,
        reason         TEXT,
        stopped_by     TEXT,
        stopped_at     INTEGER,
        cleared_by     TEXT,
        cleared_at     INTEGER,
        clear_reason   TEXT,
        updated_at     INTEGER NOT NULL DEFAULT 0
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
    `);
  }

  activateEmergencyStop(tenantId: string, actor: string, reason: string): void {
    const now = Date.now();
    this.db.prepare(
      `INSERT INTO safety_state (tenant_id, emergency_stopped, reason, stopped_by, stopped_at, updated_at)
       VALUES (?, 1, ?, ?, ?, ?)
       ON CONFLICT(tenant_id) DO UPDATE SET
          emergency_stopped=1,
          reason=excluded.reason,
          stopped_by=excluded.stopped_by,
          stopped_at=excluded.stopped_at,
          updated_at=excluded.updated_at`
    ).run(tenantId, reason, actor, now, now);
    // T7: Write audit event
    this.db.prepare(
      `INSERT INTO safety_events (tenant_id, event_type, actor, reason, created_at) VALUES (?, 'emergency_stop_activated', ?, ?, ?)`
    ).run(tenantId, actor, reason, now);
  }

  clearEmergencyStop(tenantId: string, actor: string, reason?: string): void {
    const now = Date.now();
    this.db.prepare(
      `UPDATE safety_state
       SET emergency_stopped=0, cleared_by=?, cleared_at=?, clear_reason=?, updated_at=?
       WHERE tenant_id=?`
    ).run(actor, now, reason ?? "cleared", now, tenantId);
    // T7: Write audit event
    this.db.prepare(
      `INSERT INTO safety_events (tenant_id, event_type, actor, reason, created_at) VALUES (?, 'emergency_stop_cleared', ?, ?, ?)`
    ).run(tenantId, actor, reason ?? "cleared", now);
  }

  getState(tenantId: string): SafetyState {
    const row = this.db.prepare(`SELECT * FROM safety_state WHERE tenant_id = ?`).get(tenantId) as any;
    if (!row) return { emergencyStopped: false };
    return {
      emergencyStopped: row.emergency_stopped === 1,
      reason: row.reason || undefined,
      stoppedBy: row.stopped_by || undefined,
      clearedBy: row.cleared_by || undefined,
    };
  }

  getEvents(tenantId: string, limit = 50): unknown[] {
    return this.db.prepare(
      `SELECT * FROM safety_events WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?`
    ).all(tenantId, limit) as unknown[];
  }

  assertCanExecuteTrade(tenantId: string): void {
    const state = this.getState(tenantId);
    if (state.emergencyStopped) {
      throw new Error(`EMERGENCY_STOP_ACTIVE: ${state.reason || "system pause active"}`);
    }
  }
}
