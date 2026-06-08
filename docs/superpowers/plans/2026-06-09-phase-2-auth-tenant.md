# Phase 2 Auth/Tenant Implementation Plan

> **For agentic workers:** Use `subagent-driven-development` (recommended)
> or `executing-plans` to implement this plan task-by-task.

**Goal:** Implement explicit tenant isolation, a unified key registry, and a canonical API client.
**Architecture:** Create `packages/api-contract` for OpenAPI generation. Add `api_keys` table to SQLite. Wrap MCP tool calls with `RequestContext` to enforce isolation.
**Tech Stack:** TypeScript, Python (FastAPI), SQLite, openapi-typescript.
**Audit Gate:** PASS WITH FLAGS
**Risk Flags:** HIGH (Key Exfiltration, SQLite migration strategy).

---

### Task 1: Initialize Canonical API Client (api-contract)

**Files:**
- Create: `packages/api-contract/package.json`
- Create: `packages/api-contract/tsconfig.json`
- Create: `scripts/export_openapi.py`

- [ ] **Step 1: Write the failing test** (N/A for scaffolding, but we can test the export script)
```python
# scripts/test_export_openapi.py
import subprocess
def test_export_runs():
    res = subprocess.run(["python", "scripts/export_openapi.py"], capture_output=True)
    assert res.returncode == 0
    assert b"openapi" in res.stdout
```
- [ ] **Step 2: Run — verify FAIL** `pytest scripts/test_export_openapi.py` → expected: FAIL
- [ ] **Step 3: Write minimal implementation**
```python
# scripts/export_openapi.py
import json
import sys
import os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from apps.api.main import app
from fastapi.openapi.utils import get_openapi

def export():
    schema = get_openapi(title=app.title, version=app.version, openapi_version=app.openapi_version, routes=app.routes)
    print(json.dumps(schema, indent=2))

if __name__ == "__main__":
    export()
```
```json
// packages/api-contract/package.json
{
  "name": "@nexus/api-contract",
  "version": "1.0.0",
  "main": "dist/index.js",
  "types": "dist/index.d.ts",
  "scripts": {
    "generate": "python ../../scripts/export_openapi.py > openapi.json && openapi-typescript openapi.json -o src/generated/types.ts",
    "build": "tsc"
  },
  "dependencies": {},
  "devDependencies": {
    "openapi-typescript": "^6.7.0",
    "typescript": "^5.0.0"
  }
}
```
```json
// packages/api-contract/tsconfig.json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "CommonJS",
    "declaration": true,
    "outDir": "./dist",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "forceConsistentCasingInFileNames": true
  },
  "include": ["src/**/*"]
}
```
- [ ] **Step 4: Run — verify PASS** `python scripts/export_openapi.py > /dev/null` → expected: PASS
- [ ] **Step 5: Commit** `git commit -m "feat(api-contract): init openapi exporter and package scaffolding"`

---

### Task 2: Implement NexusApiClient

**Files:**
- Create: `packages/api-contract/src/index.ts`
- Modify: `packages/api-contract/package.json`

- [ ] **Step 1: Write the failing test**
```typescript
// packages/api-contract/test/client.test.ts
import { NexusApiClient } from "../src/index";
import { expect, test } from "vitest";

test("NexusApiClient configures correctly", () => {
  const client = new NexusApiClient({ baseUrl: "http://localhost", apiKey: "test" });
  expect(client).toBeDefined();
});
```
- [ ] **Step 2: Run — verify FAIL** `pnpm --filter @nexus/api-contract test` → expected: FAIL
- [ ] **Step 3: Write minimal implementation**
```typescript
// packages/api-contract/src/index.ts
export type NexusApiClientConfig = {
  baseUrl: string;
  apiKey: string;
  timeoutMs?: number;
};

export class NexusApiClient {
  constructor(private readonly cfg: NexusApiClientConfig) {}

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const url = new URL(path, this.cfg.baseUrl);
    const res = await fetch(url, {
      ...init,
      headers: {
        "Accept": "application/json",
        "X-API-Key": this.cfg.apiKey,
        ...init.headers,
      },
      signal: AbortSignal.timeout(this.cfg.timeoutMs ?? 10000),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`NEXUS_API_${res.status}: ${body.slice(0, 500)}`);
    }
    return res.json() as Promise<T>;
  }

  async getRegimeBySymbol(args: { symbol: string; exchange: string; timeframe: string }) {
    const qs = new URLSearchParams({ exchange: args.exchange, timeframe: args.timeframe });
    return this.request<any>(`/regime/by-symbol/${encodeURIComponent(args.symbol)}?${qs}`);
  }
}
```
- [ ] **Step 4: Run — verify PASS** `pnpm --filter @nexus/api-contract test` → expected: PASS
- [ ] **Step 5: Commit** `git commit -m "feat(api-contract): implement NexusApiClient"`

---

### Task 3: Unified Key Registry (SQLite)

**Files:**
- Modify: `packages/toolkit/src/db/Database.ts`
- Create: `packages/toolkit/src/db/auth.ts`
- Modify: `apps/api/main.py`

- [ ] **Step 1: Write the failing test**
```typescript
// packages/toolkit/tests/auth.test.ts
import { expect, test } from "vitest";
import { Database } from "../src/db/Database";
import { AuthRegistry } from "../src/db/auth";

test("API key creation and verification", () => {
  const db = new Database(":memory:");
  const registry = new AuthRegistry(db);
  registry.initTables();
  const keyInfo = registry.createKey("tenant_test", "human", "trade");
  const verified = registry.verifyKey(keyInfo.rawKey);
  expect(verified).not.toBeNull();
  expect(verified?.tenantId).toBe("tenant_test");
  // Test masking
  expect(registry.getMaskedKey(keyInfo.rawKey)).toContain("...");
});
```
- [ ] **Step 2: Run — verify FAIL** `pnpm --filter @nexus/toolkit test` → expected: FAIL
- [ ] **Step 3: Write minimal implementation**
```typescript
// packages/toolkit/src/db/auth.ts
import { Database } from "./Database";
import crypto from "crypto";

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
    const pepper = process.env.NEXUS_SERVER_PEPPER || "default_pepper_change_in_prod";
    return crypto.createHmac("sha256", pepper).update(raw).digest("hex");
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
    const stmt = this.db.prepare("SELECT key_id, tenant_id, scope, actor FROM api_keys WHERE key_hash = ? AND status = 'active'");
    const row = stmt.get(hash) as any;
    if (row) {
      this.db.prepare("UPDATE api_keys SET last_used_at = ? WHERE key_id = ?").run(Date.now(), row.key_id);
      return { keyId: row.key_id, tenantId: row.tenant_id, scope: row.scope, actor: row.actor };
    }
    return null;
  }

  getMaskedKey(rawKey: string) {
    return rawKey.length > 8 ? \`\${rawKey.substring(0, 4)}...\${rawKey.slice(-4)}\` : "***";
  }
}
```
- [ ] **Step 4: Run — verify PASS** `pnpm --filter @nexus/toolkit test` → expected: PASS
- [ ] **Step 5: Commit** `git commit -m "feat(toolkit): implement AuthRegistry with hashed keys"`

---

### Task 4: Integrate RequestContext in MCP Server

**Files:**
- Modify: `packages/mcp-server/src/tools/index.ts`
- Create: `packages/toolkit/src/RequestContext.ts`

- [ ] **Step 1: Write the failing test**
```typescript
// packages/mcp-server/test/context.test.ts
import { expect, test } from "vitest";
import { RequestContext } from "@nexus/toolkit";

test("RequestContext instantiation", () => {
  const ctx = new RequestContext({ requestId: "1", tenantId: "t1", keyId: "k1", actor: "human", scope: "trade", startedAt: Date.now() });
  expect(ctx.tenantId).toBe("t1");
});
```
- [ ] **Step 2: Run — verify FAIL** `pnpm --filter @nexus/mcp-server test` → expected: FAIL
- [ ] **Step 3: Write minimal implementation**
```typescript
// packages/toolkit/src/RequestContext.ts
export type KeyScope = "read" | "trade" | "admin" | "internal";

export class RequestContext {
  public readonly requestId: string;
  public readonly tenantId: string;
  public readonly keyId: string;
  public readonly actor: string;
  public readonly scope: KeyScope;
  public readonly startedAt: number;

  constructor(args: { requestId: string; tenantId: string; keyId: string; actor: string; scope: KeyScope; startedAt: number }) {
    this.requestId = args.requestId;
    this.tenantId = args.tenantId;
    this.keyId = args.keyId;
    this.actor = args.actor;
    this.scope = args.scope;
    this.startedAt = args.startedAt;
  }
}
```
- [ ] **Step 4: Run — verify PASS** `pnpm --filter @nexus/mcp-server test` → expected: PASS
- [ ] **Step 5: Commit** `git commit -m "feat(toolkit): add RequestContext domain object"`

---

### Task 5: Refactor MCP Tools to use RequestContext

**Files:**
- Modify: `packages/mcp-server/src/tools/index.ts`
- Modify: `packages/mcp-server/src/core.ts`

- [ ] **Step 1: Write the failing test**
- [ ] **Step 2: Run — verify FAIL** (Skip direct test, rely on TypeScript compilation)
- [ ] **Step 3: Write minimal implementation**
Update `NexusToolContext` to include `requestCtx: RequestContext` instead of just `tenantId`.
(The full diff will replace `ctx.tenantId` with `ctx.requestCtx.tenantId` in `saveCredential`, `logAudit`, `pipeline.execute`, etc.).
Update `wrapTool` signature:
```typescript
wrapTool: (name: string, handler: (args: Record<string, unknown>, reqCtx: RequestContext) => Promise<ToolResult>) => (args: any) => Promise<ToolResult>;
```
- [ ] **Step 4: Run — verify PASS** `pnpm typecheck`
- [ ] **Step 5: Commit** `git commit -m "refactor(mcp): enforce RequestContext inside tool execution"`

## Task Risk Summary (task-risk-score)
<!-- task-risk-score: DO NOT DUPLICATE — update this section -->
<!-- last-run: 2026-06-08 | sprint: phase-2-auth-tenant -->

| Task | S×B/D | QBR | Risk | Boundary | Action |
|------|-------|-----|------|----------|--------|
| Task 1 | 2×2/3 | 1.3 | LOW | SINGLE | proceed normally |
| Task 2 | 2×3/3 | 2.0 | LOW | SINGLE | proceed normally |
| Task 3 | 3×3/1 | 9.0 | HIGH ⚠️ | SINGLE | decompose + handoff (requires careful prod migration strategy) |
| Task 4 | 2×2/3 | 1.3 | LOW | SINGLE | proceed normally |
| Task 5 | 3×3/2 | 4.5 | MEDIUM | SINGLE | monitor in code review |

**Summary:**
- High-risk tasks: Task 3 (Unified Key Registry) due to SQLite schema migration and existing data.
- Cross-boundary tasks: None.
- Estimated integration-test surface: 2 tasks needing integration tests.

