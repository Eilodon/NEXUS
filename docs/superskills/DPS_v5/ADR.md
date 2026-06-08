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
