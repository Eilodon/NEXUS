# MCP Safety & Functional Outage Hotfix Implementation Plan

> **For agentic workers:** Use `subagent-driven-development` (recommended)
> or `executing-plans` to implement this plan task-by-task.

**Goal:** Khắc phục đứt gãy chức năng giao tiếp nội bộ (404/401) giữa MCP Server và FastAPI, và vá lỗ hổng Emergency Stop.
**Architecture:** Sửa `fetchJson` để truyền `X-API-Key`, sửa endpoint `/regime/by-symbol`, loại bỏ việc clear Emergency Stop ngầm trong Autonomy tool.
**Tech Stack:** TypeScript, MCP, Node.js
**Audit Gate:** PASS WITH FLAGS
**Risk Flags:** HIGH tasks (Key injection)

---

### Task 1: Fix MCP Server API Calls (404/401)

**Files:**
- Modify: `packages/mcp-server/src/tools/index.ts`
- Modify: `packages/trust-bridge/src/pipeline.ts`

- [ ] **Step 1: Write the failing test (Or manual verify via curl)**
```typescript
// Since this is network logic, we'll verify by checking fetch call headers in source.
// Test: fetchJson should throw 401 if NO api key is provided.
```
- [ ] **Step 2: Run — verify FAIL** (Expected 401 Unauthorized or 404 Not Found)
- [ ] **Step 3: Write minimal implementation**
  In `packages/mcp-server/src/tools/index.ts`, update `fetchJson`:
```typescript
async function fetchJson(url: string): Promise<unknown> {
  const apiKey = process.env.NEXUS_INTERNAL_API_KEY || "";
  const res = await fetch(url, { 
    signal: AbortSignal.timeout(10_000),
    headers: {
      "X-API-Key": apiKey,
      "Content-Type": "application/json"
    }
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`HTTP ${res.status}: ${body.slice(0, 300)}`);
  }
  return res.json();
}
```
  In `packages/mcp-server/src/tools/index.ts`, replace `/regime/` with `/regime/by-symbol/`:
```typescript
const data = await fetchJson(`${regimeApiUrl}/regime/by-symbol/${encodeURIComponent(symbolOrError)}?exchange=${exchange}&timeframe=${timeframe}`) as Record<string, unknown>;
```
  In `packages/mcp-server/src/tools/index.ts`, replace `/regime/history/` (if any, it matches existing `/regime/history/` so leave it if correct).
  In `packages/trust-bridge/src/pipeline.ts`, update `_fetchRegime`:
```typescript
  private async _fetchRegime(symbol: string, exchange: string): Promise<RegimeResult> {
    const url = `${this.config.regimeApiUrl}/regime/by-symbol/${encodeURIComponent(symbol)}?exchange=${exchange}`;
    // ...
        const apiKey = process.env.NEXUS_INTERNAL_API_KEY || "";
        const res = await fetch(url, { 
          signal: AbortSignal.timeout(timeoutMs),
          headers: { "X-API-Key": apiKey }
        });
    // ...
  }
```
- [ ] **Step 4: Run — verify PASS** 
- [ ] **Step 5: Commit** `git commit -m "fix: restore mcp server api communication with backend"`

### Task 2: Hard Fail-Closed Emergency Stop

**Files:**
- Modify: `packages/mcp-server/src/tools/index.ts`
- Modify: `packages/toolkit/src/db/safety.ts`

- [ ] **Step 1: Write the failing test**
```typescript
// Test that changing autonomy does NOT clear emergency stop.
```
- [ ] **Step 2: Run — verify FAIL** 
- [ ] **Step 3: Write minimal implementation**
  In `packages/mcp-server/src/tools/index.ts`, modify `nexus_set_autonomy`:
```typescript
    ctx.wrapTool("nexus_set_autonomy", async (args) => {
      const level = args.level as "observe" | "confirm" | "auto" | "autopilot";
      
      const safety = bridge.isEmergencyStopped();
      if (safety.stopped && level !== "observe") {
        return toolError("EMERGENCY_STOP_ACTIVE", "Cannot increase autonomy while Emergency Stop is active. Clear it first.");
      }

      bridge.setAutonomyLevel(level);
      pipeline.setAutonomy(level);
      safeLogAudit({ action: "autonomy_changed", actor: "human", details: { level }, result: "approved", tenantId });
      return text(`Autonomy set to ${level}.`);
    })
```
  And add new tool:
```typescript
  server.tool(
    "nexus_clear_emergency_stop",
    ctx.withRequestSchema({ reason: z.string().min(3) }),
    ctx.wrapTool("nexus_clear_emergency_stop", async (args) => {
      clearEmergencyStop();
      bridge.setSafetyState({ emergencyStopped: false });
      safeLogAudit({ action: "emergency_stop_cleared", actor: "human", details: { reason: args.reason }, result: "approved", tenantId });
      return text(`Emergency stop cleared. Reason: ${args.reason}`);
    })
  );
```
  In `packages/toolkit/src/db/safety.ts`, add:
```typescript
  assertCanExecuteTrade(tenantId: string): void {
    const state = this.getState(tenantId);
    if (state.emergencyStopped) {
      throw new Error(`EMERGENCY_STOP_ACTIVE: ${state.reason || "system pause active"}`);
    }
  }
```
- [ ] **Step 4: Run — verify PASS**
- [ ] **Step 5: Commit** `git commit -m "fix: enforce hard fail-closed for emergency stop"`

### Task 3: Fix Frontend Regime Route

**Files:**
- Modify: `apps/frontend/src/lib/api.ts`

- [ ] **Step 1: Write the failing test**
- [ ] **Step 2: Run — verify FAIL**
- [ ] **Step 3: Write minimal implementation**
  In `apps/frontend/src/lib/api.ts`, replace `/regime/${encodeURIComponent(symbol)}` with `/regime/by-symbol/${encodeURIComponent(symbol)}`
```typescript
export async function fetchRegime(symbol: string): Promise<RegimeResponse> {
  const res = await fetchApi(`/regime/by-symbol/${encodeURIComponent(symbol)}?exchange=binance`);
  return res.json();
}
```
- [ ] **Step 4: Run — verify PASS**
- [ ] **Step 5: Commit** `git commit -m "fix: frontend route mismatch for regime data"`

---

## Task Risk Summary (task-risk-score)
<!-- task-risk-score: DO NOT DUPLICATE — update this section -->
<!-- last-run: 2026-06-09 | sprint: hotfix -->

| Task | S×B/D | QBR | Risk | Boundary | Action |
|------|-------|-----|------|----------|--------|
| Task 1 | 3×2/1 | 6 | HIGH ⚠️ | SINGLE | Requires explicit env injection |
| Task 2 | 3×2/2 | 3 | MEDIUM | SINGLE | monitor |
| Task 3 | 2×2/2 | 2 | LOW | SINGLE | proceed normally |

**Summary:**
- High-risk tasks: Task 1 (Key injection is prone to failure in docker if env vars are missing).
- Cross-boundary tasks: None
