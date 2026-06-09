# ADR: MCP Safety & Functional Outage Hotfix

## 1. Title
Enforce strict "fail-closed" Emergency Stop and restore MCP internal authentication.

## 2. Context
During the Phase 1 & 2 integration audit, a functional outage was identified: the MCP Server failed to authenticate with the FastAPI backend (401 Unauthorized) because `fetchJson` dropped the API Key, and called an outdated route (`/regime/` instead of `/regime/by-symbol/`). Concurrently, a P0 safety bypass was found: the `nexus_set_autonomy` tool implicitly cleared the Emergency Stop state, violating the fail-closed doctrine. 

## 3. Decision
We injected `X-API-Key` headers securely via `process.env.NEXUS_INTERNAL_API_KEY` (mapped to `NEXUS_API_KEY` in `docker-compose.yml`) into all `fetchJson` and `pipeline` calls. We corrected the `/regime/` endpoints to `/regime/by-symbol/`. For safety, we removed `clearEmergencyStop()` from the autonomy setting logic and introduced an explicit `nexus_clear_emergency_stop` tool requiring operator intent. We also added a hard check `assertCanExecuteTrade` in `SafetyStateService`.

## 4. Status
ACCEPTED

## 5. Consequences
* Improved Security: Emergency Stop state is now strictly enforced; Autonomy changes cannot inadvertently clear it.
* Improved Stability: MCP Server can successfully communicate with the backend, eliminating the 404/401 outage.
* Technical Debt: The frontend route was fixed, but the overarching architecture still lacks a comprehensive Backend-for-Frontend (BFF), which is planned for late Phase 2. The explicit API key injection works but could be replaced by token-based internal service mesh auth in the future.

## 6. Alternatives Considered
* Skipping the Hotfix and finishing Phase 2 first: Rejected because continuing Phase 2 with a broken core loop creates a blind spot for AI agents.
* Muting the Auth Middleware for internal requests: Rejected because it violates zero-trust principles.

## 7. Evidence
* [VERIFIED 2026-06-09] `SafetyStateService.assertCanExecuteTrade` successfully throws when emergency stop is active (Unit test in `packages/toolkit/tests/safety.test.ts`).
* [VERIFIED 2026-06-09] `nexus_set_autonomy` requires clearance of emergency stop prior to increasing autonomy level (`packages/mcp-server/src/tools/index.ts`).
* [VERIFIED 2026-06-09] Typecheck passes on all packages indicating structural safety.

## 8. Owner
NEXUS Core Team (AI Agent Operator)

## 8b. Known Debts (PATTERN-DEBT)
PATTERN-DEBT entries introduced or affected by this change:
- PATTERN-DEBT-hardcoded-env-keys: [status OPEN] — [remaining count 1]

## 9. Next Cycle Trigger
When the FastAPI API Keys database requires rotation OR when `sqlite` lock contention is observed resulting from API Key verification overhead exceeding 50ms per request.

## 10. Cycle Retrospective
- What assumption proved wrong during this implementation? We assumed the backend accepted internal requests without API keys, but `verify_api_key` explicitly demands it.
- What surprised us about the codebase / domain / dependencies? The `docker-compose.yml` mapped `NEXUS_API_KEY` to the MCP Server, whereas the code expected `NEXUS_INTERNAL_API_KEY`, creating a mismatch that caused runtime failures despite "working" code.
- What would we design differently if starting over? We would enforce API contract generation (OpenAPI -> TS) strictly *before* doing any frontend/MCP adjustments.
- What debt was knowingly created and why? We appended headers manually to `fetchJson` instead of using a fully generated client because the Canonical API Client is the primary focus of the remaining Phase 2 effort.
- What signal should the next cycle watch for? SQLite `database is locked` errors during high-frequency fetching, which would prompt an in-memory cache for API keys.
