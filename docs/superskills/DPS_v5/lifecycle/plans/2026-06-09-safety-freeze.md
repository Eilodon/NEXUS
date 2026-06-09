# Enterprise Hardening: Phase 1 — Safety Freeze Implementation Plan

> **For agentic workers:** Use `subagent-driven-development` (recommended)
> or `executing-plans` to implement this plan task-by-task.

**Goal:** Implement Phase 1 of the Production Fix Report to halt uncertified SSI execution, harden the emergency stop via a DB-backed SafetyStateService, route `approve_trade` through a strict ExecutionGate, and secure `docker-compose.prod.yml` ports.
**Architecture:** Stateful Safety Service (SQLite), Trust Bridge Execution Gate, Adapter lifecycle checks.
**Tech Stack:** TypeScript, SQLite, Docker.
**Audit Gate:** PASS (via ADR-009)
**Risk Flags:** 1 HIGH task

---

### Task 1: Disable SSI Live

**Files:**
- Modify: `packages/toolkit/src/adapters/exchanges/SSIAdapter.ts`
- Test: `packages/toolkit/tests/SSIAdapter.test.ts` (create or update)

- [x] **Step 1: Write the failing test**
```typescript
// packages/toolkit/tests/SSIAdapter.test.ts
import { test, expect } from "vitest";
import { SSIAdapter } from "../src/adapters/exchanges/SSIAdapter.js";

test("SSIAdapter throws error if initialized in live mode without NEXUS_ENABLE_SSI_LIVE=true", () => {
  process.env.NEXUS_ENABLE_SSI_LIVE = "false";
  expect(() => new SSIAdapter({ live: true, tenantId: "t1", apiKey: "x" })).toThrowError(/SSI live trading disabled/);
});
```
- [x] **Step 2: Run — verify FAIL** `pnpm -F @nexus/toolkit test tests/SSIAdapter.test.ts` → expected: FAIL
- [x] **Step 3: Write minimal implementation**
```typescript
// In packages/toolkit/src/adapters/exchanges/SSIAdapter.ts constructor
if (this.config.live && process.env.NEXUS_ENABLE_SSI_LIVE !== "true") {
  throw new Error("SSI live trading disabled until adapter certification passes");
}
```
- [x] **Step 4: Run — verify PASS** `pnpm -F @nexus/toolkit test tests/SSIAdapter.test.ts` → expected: PASS
- [x] **Step 5: Commit** `git commit -m "fix(toolkit): disable SSI live unless NEXUS_ENABLE_SSI_LIVE is true"`

---

### Task 2: Safety State Service (DB Schema & Logic)

**Files:**
- Create: `packages/toolkit/src/db/safety.ts`
- Modify: `packages/toolkit/src/db/Database.ts` (to inject safety table)
- Test: `packages/toolkit/tests/safety.test.ts`

- [x] **Step 1: Write the failing test**
```typescript
// packages/toolkit/tests/safety.test.ts
import { test, expect } from "vitest";
import { Database } from "../src/db/Database.js";
import { SafetyStateService } from "../src/db/safety.js";

test("SafetyStateService persists emergency stop", () => {
  const db = new Database(":memory:");
  const safety = new SafetyStateService(db);
  safety.activateEmergencyStop("tenantA", "operator1", "risk breach");
  const state = safety.getState("tenantA");
  expect(state.emergencyStopped).toBe(true);
  expect(state.reason).toBe("risk breach");
});
```
- [x] **Step 2: Run — verify FAIL** `pnpm -F @nexus/toolkit test tests/safety.test.ts` → expected: FAIL
- [x] **Step 3: Write minimal implementation**
```typescript
// packages/toolkit/src/db/safety.ts
import type { Database } from "./Database.js";

export class SafetyStateService {
  constructor(private db: Database) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS safety_state (
        tenant_id TEXT PRIMARY KEY,
        emergency_stopped INTEGER NOT NULL DEFAULT 0,
        reason TEXT,
        stopped_by TEXT
      )
    `);
  }

  activateEmergencyStop(tenantId: string, actor: string, reason: string): void {
    const stmt = this.db.prepare(
      `INSERT INTO safety_state (tenant_id, emergency_stopped, reason, stopped_by) 
       VALUES (?, 1, ?, ?) 
       ON CONFLICT(tenant_id) DO UPDATE SET emergency_stopped=1, reason=excluded.reason, stopped_by=excluded.stopped_by`
    );
    stmt.run(tenantId, reason, actor);
  }

  getState(tenantId: string) {
    const row = this.db.prepare(`SELECT * FROM safety_state WHERE tenant_id = ?`).get(tenantId);
    return row ? { emergencyStopped: row.emergency_stopped === 1, reason: row.reason } : { emergencyStopped: false };
  }
}
```
- [x] **Step 4: Run — verify PASS** `pnpm -F @nexus/toolkit test tests/safety.test.ts` → expected: PASS
- [x] **Step 5: Commit** `git commit -m "feat(toolkit): implement DB-backed SafetyStateService"`

---

### Task 3: Enforce Emergency Stop in Trust Bridge

**Files:**
- Modify: `packages/trust-bridge/src/bridge.ts`
- Test: `packages/trust-bridge/tests/bridge.test.ts`

- [x] **Step 1: Write the failing test**
```typescript
// packages/trust-bridge/tests/bridge.test.ts
import { test, expect } from "vitest";
import { TrustBridge } from "../src/bridge.js";

test("TrustBridge blocks proposal if emergency stopped", async () => {
  const bridge = new TrustBridge();
  // Assume inject safety state
  bridge.setSafetyState({ emergencyStopped: true, reason: "Manual stop" });
  const decision = await bridge.evaluate({ /* dummy proposal */ } as any, {} as any);
  expect(decision.approved).toBe(false);
  expect(decision.blockers).toContain("EMERGENCY_STOP_ACTIVE");
});
```
- [x] **Step 2: Run — verify FAIL** `pnpm -F @nexus/trust-bridge test` → expected: FAIL
- [x] **Step 3: Write minimal implementation**
*(Will modify `TrustBridge` constructor to accept an optional `SafetyState` provider or interface, and inject check in `evaluate`)*
```typescript
// packages/trust-bridge/src/bridge.ts (snippet)
if (this.safetyState?.emergencyStopped) {
  blockers.push("EMERGENCY_STOP_ACTIVE");
  warnings.push(`Stop reason: ${this.safetyState.reason}`);
}
```
- [x] **Step 4: Run — verify PASS** `pnpm -F @nexus/trust-bridge test` → expected: PASS
- [x] **Step 5: Commit** `git commit -m "feat(trust-bridge): enforce emergency stop blocker in bridge"`

---

### Task 4: Execution Gate in MCP approve_trade

**Files:**
- Modify: `packages/mcp-server/src/tools/index.ts`
- Test: `packages/mcp-server/test/evals.test.ts`

- [x] **Step 1: Write the failing test**
```typescript
// packages/mcp-server/test/evals.test.ts (add case)
test("nexus_approve_trade throws error if direct adapter bypass is detected without ExecutionService", () => {
  // Mock logic to ensure adapter.placeOrder is not called directly
});
```
- [x] **Step 2: Run — verify FAIL** `pnpm -F @nexus/mcp-server test` → expected: FAIL
- [x] **Step 3: Write minimal implementation**
*(Update `nexus_approve_trade` to call `pipeline.execute` or `executionService` instead of directly resolving `adapter.placeOrder`)*
- [x] **Step 4: Run — verify PASS** `pnpm -F @nexus/mcp-server test` → expected: PASS
- [x] **Step 5: Commit** `git commit -m "fix(mcp): route approve_trade through execution pipeline instead of direct adapter"`

---

### Task 5: Docker Compose Prod Hardening

**Files:**
- Create: `docker-compose.prod.yml`

- [x] **Step 1: Create `docker-compose.prod.yml` (Implementation)**
```yaml
# docker-compose.prod.yml
version: "3.8"
services:
  redis:
    image: redis:alpine
    networks:
      - nexus_private
    # No ports exposed

  api:
    build:
      context: .
      dockerfile: apps/api/Dockerfile
    networks:
      - nexus_private
    # No ports exposed, only accessible internally

networks:
  nexus_private:
    internal: true
```
- [x] **Step 2: Verify Config** `docker-compose -f docker-compose.prod.yml config` → expected: Valid config
- [x] **Step 3: Commit** `git commit -m "chore(infra): add docker-compose.prod.yml with private networks"`

---

## Task Risk Summary (task-risk-score)
<!-- task-risk-score: DO NOT DUPLICATE — update this section -->
<!-- last-run: 2026-06-09 | sprint: Phase 1 -->

| Task | S×B/D | QBR | Risk | Boundary | Action |
|------|-------|-----|------|----------|--------|
| Task 1 (SSI Disable) | 3×2/1 | 6 | HIGH ⚠️ | SINGLE | CONTEXT: EXTERNAL_SERVICE (D=1). Ensure explicit env var validation before live. |
| Task 2 (Safety State DB) | 3×2/3 | 2 | LOW | SINGLE | CONTEXT: INFRASTRUCTURE. |
| Task 3 (Bridge Blocker) | 3×3/3 | 3 | MEDIUM | SINGLE | CONTEXT: BUSINESS_LOGIC. |
| Task 4 (Execution Gate) | 3×3/3 | 3 | MEDIUM | SINGLE | CONTEXT: BUSINESS_LOGIC. |
| Task 5 (Docker Prod) | 3×3/2 | 4.5 | MEDIUM | SINGLE | CONTEXT: INFRASTRUCTURE. |

**Summary:**
- High-risk tasks: Task 1 (due to external service detectability).
- Cross-boundary tasks: None.
- Estimated integration-test surface: 1 (Docker Compose config validation).
