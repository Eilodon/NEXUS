import { test, expect, describe, beforeEach } from "vitest";
import { initDatabase, closeDatabase } from "../src/db/Database.js";
import { SafetyStateService } from "../src/db/safety.js";

describe("SafetyStateService", () => {
  beforeEach(() => {
    closeDatabase();
  });

  test("persists emergency stop state", () => {
    const db = initDatabase(":memory:");
    const safety = new SafetyStateService(db);
    
    // Initially false
    let state = safety.getState("tenantA");
    expect(state.emergencyStopped).toBe(false);
    
    // Activate
    safety.activateEmergencyStop("tenantA", "operator1", "risk breach");
    
    // Verify
    state = safety.getState("tenantA");
    expect(state.emergencyStopped).toBe(true);
    expect(state.reason).toBe("risk breach");
    expect(state.stoppedBy).toBe("operator1");

    // Clear
    safety.clearEmergencyStop("tenantA", "operator2");
    
    state = safety.getState("tenantA");
    expect(state.emergencyStopped).toBe(false);
    expect(state.clearedBy).toBe("operator2");
  });

  test("assertCanExecuteTrade throws when emergency stop is active", () => {
    const db = initDatabase(":memory:");
    const safety = new SafetyStateService(db);
    
    // Should not throw initially
    expect(() => safety.assertCanExecuteTrade("tenantA")).not.toThrow();

    // Activate emergency stop
    safety.activateEmergencyStop("tenantA", "operator1", "risk breach");

    // Should throw now
    expect(() => safety.assertCanExecuteTrade("tenantA")).toThrowError(/EMERGENCY_STOP_ACTIVE: risk breach/);

    // Clear it
    safety.clearEmergencyStop("tenantA", "operator2");

    // Should not throw
    expect(() => safety.assertCanExecuteTrade("tenantA")).not.toThrow();
  });
});
