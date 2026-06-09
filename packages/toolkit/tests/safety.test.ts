import { expect, test, describe } from "vitest";
import Database from "better-sqlite3";
import { SafetyStateService } from "../src/db/safety";

describe("SafetyStateService Hotfix", () => {
  test("assertCanExecuteTrade throws when emergency stop is active", () => {
    const db = new Database(":memory:");
    db.exec(`
      CREATE TABLE safety_state (
        tenant_id TEXT PRIMARY KEY,
        emergency_stopped INTEGER NOT NULL DEFAULT 0,
        reason TEXT,
        stopped_by TEXT,
        cleared_by TEXT,
        updated_at INTEGER NOT NULL
      );
    `);
    const service = new SafetyStateService(db);
    
    // Should not throw initially
    expect(() => service.assertCanExecuteTrade("tenant1")).not.toThrow();

    // Activate emergency stop
    service.activateEmergencyStop("tenant1", "admin", "market crash");

    // Should throw now
    expect(() => service.assertCanExecuteTrade("tenant1")).toThrowError(/EMERGENCY_STOP_ACTIVE: market crash/);

    // Clear it
    service.clearEmergencyStop("tenant1", "admin");

    // Should not throw
    expect(() => service.assertCanExecuteTrade("tenant1")).not.toThrow();
  });
});
