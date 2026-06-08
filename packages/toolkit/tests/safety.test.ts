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
});
