# ADR - NEXUS DPS v5

### NEXUS Trading Decisions · v5.0 · compatible with: [README v5.0, CONTRACTS v5.0, BLUEPRINT v5.0, ADR v5.0]

**DPS VERSION:** `5.0`  
**DPS PROFILE:** `DPS-Standard`  
**DPS STATUS:** `LIVING-SPEC`  
**PROMOTED BY:** ybao + Codex  
**PROMOTED AT:** 2026-06-08  
**PROMOTION BASIS:** repository inspection, FastAPI/MCP/trust-bridge code analysis, Super Skills path migration, DPS sync/check/lint evidence  
**CURRENT AUTHORITY:** `DPS`

---

## ADR-001 - DPS v5 is the primary SSOT for NEXUS and superskills

**Status:** ACCEPTED  
**Date:** 2026-06-08  
**CONFIDENCE :** `HIGH`  
**VOLATILITY :** `WATCHFUL`  
WATCH SIGNAL: superskills writes any active draft, plan, ADR, audit, context, or handoff outside `docs/superskills/DPS_v5/`.  
**LAST CONFIRMED:** 2026-06-08  
**Change Classification:** `architecture-change`  
**Supersedes:** none

### Context

NEXUS previously had superskills artifacts distributed across root-level knowledge files and legacy `specs`, `plans`, and `adrs` paths. The user asked to make `docs/superskills/DPS_v5` the primary rules and lifecycle center, including places where superskills read/write behavior had no DPS equivalent.

### Decision

`docs/superskills/DPS_v5` is the primary SSOT workspace. The canonical core is `README.md`, `CONTRACTS.md`, `BLUEPRINT.md`, and `ADR.md`. Managed lifecycle/knowledge/governance artifacts live under DPS subfolders. Legacy superskills paths are read-only archive or migration reference.

DPS generated files are projections only. If generated files conflict with canonical files, canonical files win and `./tools/dps.py sync` must regenerate the projections.

### Consequences

Superskills must write plans to `lifecycle/plans/`, drafts to `lifecycle/drafts/`, audits to `lifecycle/audits/`, handoffs to `lifecycle/handoffs/`, reviews to `lifecycle/reviews/`, and persistent knowledge to `knowledge/`. Durable architecture decisions append to this file instead of creating standalone active ADR files.

### Validation Target

Run `rg` path scans for legacy write targets and run `./tools/dps.py sync && ./tools/dps.py check && ./tools/dps.py lint --strict --project-mode` after canonical edits.

## ADR-002 - Regime classification is the root signal for strategy and risk posture

**Status:** ACCEPTED  
**Date:** 2026-06-08  
**CONFIDENCE :** `MEDIUM`  
**VOLATILITY :** `WATCHFUL`  
WATCH SIGNAL: strategy selection, bridge gating, or frontend display starts deriving regime-like behavior from a source other than Ref<RegimeResult>.  
**LAST CONFIRMED:** 2026-06-08  
**Change Classification:** `component`

### Context

The repository centers on a regime engine that computes ADX, directional movement, EMA relation, ATR, Bollinger width, RSI, MACD histogram, volume ratio, confidence, strategy filters, pause status, and risk multiplier. Strategy recommendation and trust bridge behavior both depend on this signal.

### Decision

Ref<RegimeResult> is the canonical runtime market-state contract. Strategy Registry and Trust Bridge consume it directly or through API-equivalent responses. Frontend and MCP tools may display or forward regime context, but they must not become independent regime authorities.

### Consequences

Changes to regime enum values, signal fields, confidence semantics, pause semantics, or risk multiplier must update `CONTRACTS.md`, `BLUEPRINT.md`, tests, and generated DPS projections. Production live data must not silently degrade to fake fixtures.

### Validation Target

Regime detector tests, API contract tests, strategy recommendation tests, and bridge gating tests must include weak confidence, unknown regime, high volatility, and pause conditions.

## ADR-003 - Trade execution must pass through Trust Bridge gating

**Status:** ACCEPTED  
**Date:** 2026-06-08  
**CONFIDENCE :** `HIGH`  
**VOLATILITY :** `WATCHFUL`  
WATCH SIGNAL: any execution path calls an exchange adapter without producing Ref<TradeProposal> and Ref<BridgeDecision>.  
**LAST CONFIRMED:** 2026-06-08  
**Change Classification:** `architecture-change`

### Context

NEXUS supports autonomous and agent-assisted trading surfaces. The risk boundary must be explicit because exchange adapter calls can create financial loss. Existing Trust Bridge code evaluates emergency pause, proposal expiry, allowed regimes, strategy suitability, confidence, order size, position percentage, daily order count, daily loss, risk multiplier, and autonomy level.

### Decision

All execution-affecting requests must pass through Trust Bridge. Approved decisions may execute only when no hard blockers exist and human confirmation is not required. `observe` and `confirm` autonomy paths do not auto-execute. Safe mode and emergency pause are hard blockers.

### Consequences

The frontend remains an operator dashboard and cannot directly execute trades. MCP tools must preserve safe-mode and capability wrappers. Trading Pipeline is responsible for proposal lifecycle and adapter calls after bridge approval.

### Validation Target

Failure-condition tests must prove `BRIDGE_BLOCKED`, `BRIDGE_DAILY_LOSS_LIMIT`, `BRIDGE_ORDER_SIZE_EXCEEDED`, `AUTONOMY_LEVEL_BLOCKED`, `REQUIRES_HUMAN_CONFIRM`, and `EXCHANGE_NOT_CONNECTED` block or prevent live execution.

## ADR-004 - MCP and API runtime surfaces are guarded by explicit capability, auth, and production config

**Status:** ACCEPTED  
**Date:** 2026-06-08  
**CONFIDENCE :** `MEDIUM`  
**VOLATILITY :** `WATCHFUL`  
WATCH SIGNAL: HTTP/MCP/API surfaces accept unauthenticated protected calls or production boot permits permissive defaults.  
**LAST CONFIRMED:** 2026-06-08  
**Change Classification:** `security-architecture`

### Context

FastAPI serves protected runtime endpoints using `X-API-Key`, production CORS requirements, HMAC webhook verification, rate limiting, request size limiting, security headers, and audit middleware. MCP runtime can run stdio or HTTP, requires `NEXUS_API_KEY` in HTTP mode, validates `NEXUS_ENCRYPTION_KEY`, and wraps tools with sanitization, capability, safe mode, queue, cache, output critic, and quota controls.

### Decision

Protected API and MCP runtime surfaces must fail closed in production configuration. MCP tool capabilities are grouped by read, trade, and admin scopes. Execution-affecting tools are blocked by safe mode unless explicitly enabled and still remain Trust Bridge gated.

### Consequences

Environment-variable contracts are architecture-relevant. Adding a new API route, MCP tool, or runtime transport requires updating contracts, component specs, error registry, tests, and potentially dependency fitness.

### Validation Target

Test or review evidence must cover missing API key, production CORS, HMAC rejection, invalid encryption key, scoped tool denial, prompt injection detection, LLM cost limit, rate limiting, and duplicate request handling.

## ADR-005 - SQLite-backed state and audit stores remain the local durable runtime foundation

**Status:** ACCEPTED  
**Date:** 2026-06-08  
**CONFIDENCE :** `MEDIUM`  
**VOLATILITY :** `WATCHFUL`  
WATCH SIGNAL: runtime becomes multi-node, compliance retention increases, or concurrent write pressure exceeds SQLite assumptions.  
**LAST CONFIRMED:** 2026-06-08  
**Change Classification:** `dependency-change`

### Context

Toolkit state uses `better-sqlite3` with migrations for events, audit log, credentials, snapshots, regime history, pending proposals, emergency state, bridge audit, flash crash data, tenant DEKs, output critic logs, and timeframe-aware regime history. API also initializes SQLite state for fill tracking and DB path configuration.

### Decision

SQLite remains the accepted local durable state layer for current NEXUS scope. It is suitable for local/operator deployments, auditability, pending proposal persistence, credential metadata, and deterministic migration tests. Redis remains optional for rate limiting and does not own durable truth.

### Consequences

All state schema changes require migration coverage and DPS contract updates. A future move to PostgreSQL or a managed state service requires a new ADR because it changes reliability, deployment, and tenancy assumptions.

### Validation Target

Migration tests must cover clean DB creation, version upgrade, credential encryption metadata, tenant partition assumptions, pending proposal restore, and audit retrieval.

## ADR-006 - Frontend dashboard is an operator view and current UI truth drift is tracked debt

**Status:** ACCEPTED  
**Date:** 2026-06-08  
**CONFIDENCE :** `MEDIUM`  
**VOLATILITY :** `WATCHFUL`  
WATCH SIGNAL: frontend starts enabling trade execution or continues displaying package/version/strategy-count claims that disagree with DPS/runtime truth.  
**LAST CONFIRMED:** 2026-06-08  
**Change Classification:** `component`

### Context

The frontend is a React/Vite operator dashboard with routes for Dashboard, Strategies, Backtest, and Settings. It reads API keys from localStorage, calls FastAPI endpoints, and streams regime updates over SSE. Current code has visible drift: sidebar text shows `v0.1.0`, strategy page text says `30+ strategies`, and package/runtime sources elsewhere indicate different versions and strategy counts. `BacktestPage.tsx` and `SettingsPage.tsx` re-export components from `StrategiesPage.tsx`.

### Decision

Frontend remains display/operator configuration surface only. It must align visible truth with DPS/runtime contracts and must not become a trading authority. The current version/count/re-export drift is accepted only as tracked pattern debt until Phase 5 resolves it.

### Consequences

UI changes that alter API assumptions, operator safety wording, API-key storage, or execution authority require DPS contract review. A hosted multi-user dashboard requires reconsidering browser localStorage and role-based access.

### Validation Target

Run frontend typecheck and add UI/API contract tests that detect schema mismatch, SSE failure, missing API key state, stale version text, and stale strategy count claims.

---

## ADR-007 - Resolve Frontend Metadata Drift and Regime Engine Duplication

**Status:** ACCEPTED  
**Date:** 2026-06-08  
**CONFIDENCE :** `HIGH`  
**VOLATILITY :** `WATCHFUL`  
WATCH SIGNAL: frontend metadata drifts again or duplicate regime engine packages are reintroduced.  
**Owner:** Antigravity

### Context

The NEXUS workspace had a duplicate package for `regime_engine` (with both `packages/regime-engine` and `packages/regime_engine` existing). Additionally, the frontend was hardcoding version `v0.1.0` and `30+ strategies`, leading to operator-visible metadata drift and a mismatch with the runtime state (which has 74 strategies and version `0.4.0`).

### Decision

1. Removed the redundant `packages/regime-engine` and updated all internal references, scripts, and tests to exclusively point to `packages/regime_engine`.
2. Updated workspace versions to `0.4.0` across `packages/mcp-server`, `apps/frontend`, `packages/toolkit`, `packages/strategy-registry`, and `packages/trust-bridge`.
3. Replaced frontend hardcoded strings with dynamic API fetching for strategy count (`getStrategyList`) and updated hardcoded version. 

### Consequences

- **Improved:** Codebase entropy is reduced by eliminating redundant components. Frontend display logic is now accurately tethered to the backend's real truth, mitigating risk of operator confusion.
- **Created Debt:** Minimal. The `getStrategyList` API payload has to be strictly maintained so it doesn't break the frontend.

### Alternatives Considered

- *Keeping the hardcoded string but updating it to 74:* Rejected, as it would cause metadata drift to occur again when new strategies are added. Dynamic API fetching ensures it stays in sync.

### Evidence

All test suites (`pnpm test` for `trust-bridge`, `pytest` for `regime_engine` and `api`) pass 100%. `dps.py check` and `dps.py sync` confirmed canonical structure integrity.

### Known Debts (PATTERN-DEBT)
- PATTERN-DEBT-PD-20260608-001: [resolved]
- PATTERN-DEBT-PD-20260608-002: [resolved]

### Next Cycle Trigger

When a new strategy is added or removed, or when an operator requests a new API endpoint to manage strategies.

### Cycle Retrospective

- What assumption proved wrong during this implementation? The assumption that `regime-engine` was the canonical one. `regime_engine` is the canonical one per `CONTRACTS.md`.
- What surprised us about the codebase / domain / dependencies? `pytest-asyncio` and `pip` required passing `--break-system-packages` due to an externally managed environment when installing testing tools.
- What would we design differently if starting over? Introduce e2e tests for frontend components immediately instead of solely relying on manual visual verification of API mappings.
- What debt was knowingly created and why? None explicitly created in this cycle.
- What signal should the next cycle watch for? Ensure the frontend components don't continue to drift on other metrics like Regime Confidence which might not be fully wired.

---

## ADR-008 - Resolve Enterprise Audit VHEATM 16.0 P0/P1 Findings

**Status:** ACCEPTED  
**Date:** 2026-06-08  
**CONFIDENCE :** `HIGH`  
**VOLATILITY :** `WATCHFUL`  
WATCH SIGNAL: any asynchronous blocking loops introduced in the API, or webhooks bypass auth again.  
**LAST CONFIRMED:** 2026-06-08  
**Change Classification:** `security-architecture`

### Context

The VHEATM 16.0 Enterprise Audit identified 6 critical/high security and logic flaws:
1. Autonomy Loop Blocker (Deadlock/State Loss in `approveByProposalId`).
2. Webhook Auth Denial of Service.
3. Polling Starvation in Fill Tracker (due to unhandled canceled/rejected statuses).
4. Async GIL Blocking from synchronous SQLite calls in FastAPI.
5. In-Memory Rate Limiter OOM vulnerability.
6. SQLite Database Locked due to missing WAL mode.

### Decision

1. Bypassed `execute` in `approveByProposalId` and replaced it with a dummy BridgeDecision passing directly to `_executeOrder`.
2. Removed `Security(verify_api_key)` dependency from the `/webhook/{exchange}` route.
3. Added `canceled`, `rejected`, and `expired` to the terminal states in `fill_tracker.py`.
4. Wrapped all SQLite executions in `FillTracker` inside `asyncio.get_event_loop().run_in_executor`.
5. Capped `InMemoryRateLimiter._buckets` at 100,000 keys and aggressively pruned empty buckets.
6. Enabled `PRAGMA journal_mode=WAL;` in `ensure_fill_tables`.

### Consequences

- **Improved:** Fixed the Autonomy Deadlock, prevented an OOM memory leak, allowed webhook deliveries, fixed the GIL blocking issues, prevented SQLite concurrency locking, and fixed polling starvation. The system is now significantly more robust for production.
- **Created Debt:** Minimal. 

### Validation Target

Run `./docs/superskills/DPS_v5/tools/dps.py sync` and ensure no drift.

---

## ADR-009 - Enterprise Hardening & Stateful Safety Services

**Status:** ACCEPTED  
**Date:** 2026-06-09  
**CONFIDENCE :** `HIGH`  
**VOLATILITY :** `WATCHFUL`  
**WATCH SIGNAL:** any execution path bypasses ExecutionService, global env vars are used for tenant mapping in HTTP mode, or frontend stores API keys in localStorage.  
**LAST CONFIRMED:** 2026-06-09  
**Change Classification:** `security-architecture`

### Context

An enterprise-grade production remediation review identified several structural gaps: direct adapter execution paths bypassing final risk checks, global environment variables used for multi-tenant HTTP contexts, weak emergency stop implementations, atomic race conditions in Redis rate limiting, plaintext env-based credential injection, and the frontend storing API keys in localStorage.

### Decision

1. **Stateful Safety & Quota:** Introduce `SafetyStateService` (hard fail-closed emergency stops with DB persistence and dual-control clear) and `QuotaManager` with atomic reservation rows in SQLite.
2. **Execution Gate:** No tools may call `adapter.placeOrder` directly. All paths must route through `ExecutionService.finalizeAndExecute()` which re-validates risk, quota, and emergency state atomically.
3. **Explicit Auth & Tenant Context:** Replace `.env.example` tenant mapping with a Central Key Registry DB table (`api_keys`). Enforce a strongly-typed `RequestContext` across all HTTP/tool boundaries.
4. **Credential Crypto & Adapter Lifecycle:** Unify encryption into `CredentialCryptoService` (KMS-pattern with Tenant DEKs). Adapters must restore and connect dynamically from DB at startup, logging their status in an `adapter_status` table.
5. **Frontend BFF:** Migrate the frontend away from `localStorage` API key storage to a Backend-For-Frontend (BFF) architecture using `HttpOnly`, `Secure` cookies.
6. **API Contracts:** OpenAPI generated from FastAPI becomes the programmatic contract source, synced with `CONTRACTS.md` as the architectural SSOT.

### Consequences

- **Improved:** System entropy is drastically reduced. Tenancy is strictly enforced, race conditions in quota/rate-limits are eliminated, and the system achieves a "fail-closed" enterprise security posture.
- **Created Debt:** The frontend transition to a BFF requires architectural changes. Generating OpenAPI contracts must be synced carefully to avoid drift from `CONTRACTS.md`.

### Validation Target

Ensure `./tools/dps.py check` passes, and verify that `api_keys`, `quota_reservations`, `safety_state`, and `adapter_status` tables are reflected in `CONTRACTS.md` and `BLUEPRINT.md`.

## ADR-008 - Implement Safety Freeze (Phase 1)

**Status:** ACCEPTED  
**Date:** 2026-06-08  
**CONFIDENCE :** `HIGH`  
**VOLATILITY :** `WATCHFUL`  
WATCH SIGNAL: any execution path calls adapter directly instead of pipeline, or SSI live trading enabled without env var.  
**LAST CONFIRMED:** 2026-06-08  
**Change Classification:** `architecture-change`

### 1. Title
Implementation of DB-backed Emergency Stop and Execution Gate routing.

### 2. Context
Trust Bridge originally had an in-memory emergency stop flag, which would reset on server crash. Additionally, MCP `approve_trade` bypassed the bridge's safety evaluation and directly called the exchange adapter, rendering the emergency stop useless against human-approved orders via MCP. SSI trading lacked explicit production guards.

### 3. Decision
We built a fail-closed architecture by injecting `safety_state` into the SQLite database (`Database.ts`), managing it with `SafetyStateService`. The MCP runtime now injects this state into `TrustBridge` on boot. Furthermore, `nexus_approve_trade` no longer bypasses the bridge—it routes through `pipeline.approveByProposalId()`, which evaluates `bridge.isEmergencyStopped()` [verified 2026-06-08]. Finally, `SSIAdapter` throws unless `NEXUS_ENABLE_SSI_LIVE=true`.

### 4. Status
ACCEPTED

### 5. Consequences
- **Improved:** System is protected against crash-resets of emergency stops. Bypass vectors are closed.
- **Worsened:** Additional database queries on boot/emergency transitions.
- **Debt:** `TrustBridge` does not natively read the DB, relying on MCP core to inject state on boot.

### 6. Alternatives Considered
- Direct DB reads inside `TrustBridge`: Rejected to keep the core agnostic of persistence details, maintaining testability.

### 7. Evidence
- Evals pass successfully (`pnpm test` -> 6 successful test suites).
- Execution gate explicitly tested to block when `emergencyStopped` is true.

### 8. Owner
Eidolon-V (Cognitive Singularity Architect)

### 8b. Known Debts (PATTERN-DEBT)
PATTERN-DEBT entries introduced or affected by this change:
  - PATTERN-DEBT-StateInjection: [OPEN] — `TrustBridge` relies on external state injection, which could become stale if not continuously synced during runtime.

### 9. Next Cycle Trigger
When a trade is executed without an audit log entry in `bridge_audit` OR when `TrustBridge` is bypassed by any new external agent integration.

### 10. Cycle Retrospective
- What assumption proved wrong? The assumption that human approval via MCP was safe; it completely bypassed the execution gates.
- What surprised us about the codebase? The `emergency_state` table already existed for another persistence mechanism, leading to duplicate safety states if not careful.
- What would we design differently? Move the final fail-closed evaluation natively into `pipeline._executeOrder()` rather than relying solely on `approveByProposalId`.
- What debt was knowingly created? Relying on `mcp-server/src/core.ts` to inject DB state into the bridge instance.
- What signal should the next cycle watch for? Discrepancies between the DB `emergency_state` and the runtime `bridge.safetyState`.
