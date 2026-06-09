import type { Database } from "better-sqlite3";

export interface SafetyState {
  emergencyStopped: boolean;
  reason?: string;
  stoppedBy?: string;
  clearedBy?: string;
}

export class SafetyStateService {
  constructor(private db: Database) {}

  activateEmergencyStop(tenantId: string, actor: string, reason: string): void {
    const stmt = this.db.prepare(
      `INSERT INTO safety_state (tenant_id, emergency_stopped, reason, stopped_by, updated_at) 
       VALUES (?, 1, ?, ?, ?) 
       ON CONFLICT(tenant_id) DO UPDATE SET 
          emergency_stopped=1, 
          reason=excluded.reason, 
          stopped_by=excluded.stopped_by,
          updated_at=excluded.updated_at`
    );
    stmt.run(tenantId, reason, actor, Date.now());
  }

  clearEmergencyStop(tenantId: string, actor: string): void {
    const stmt = this.db.prepare(
      `UPDATE safety_state 
       SET emergency_stopped=0, cleared_by=?, updated_at=?
       WHERE tenant_id=?`
    );
    stmt.run(actor, Date.now(), tenantId);
  }

  getState(tenantId: string): SafetyState {
    const stmt = this.db.prepare(`SELECT * FROM safety_state WHERE tenant_id = ?`);
    const row = stmt.get(tenantId) as any;
    
    if (!row) {
      return { emergencyStopped: false };
    }
    
    return { 
      emergencyStopped: row.emergency_stopped === 1, 
      reason: row.reason || undefined,
      stoppedBy: row.stopped_by || undefined,
      clearedBy: row.cleared_by || undefined
    };
  }

  assertCanExecuteTrade(tenantId: string): void {
    const state = this.getState(tenantId);
    if (state.emergencyStopped) {
      throw new Error(`EMERGENCY_STOP_ACTIVE: ${state.reason || "system pause active"}`);
    }
  }
}
