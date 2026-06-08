# ADR: Phase 2 Auth & Tenant Isolation

## 1. Title
Unified AuthRegistry with Fail-Closed Key Hashing and RequestContext Multi-Tenancy

## 2. Context
NEXUS previously relied on environment variables for API keys and global strings for tenant IDs. This "loose" structure created trust boundary risks (keys stored in plain text, potential for bypasses on misconfiguration) and prevented proper propagation of multi-tenant request contexts from the API to the internal MCP tool execution environment.

## 3. Decision
We implemented a unified `AuthRegistry` in `@nexus/toolkit` using `better-sqlite3`. All API keys are now generated with a cryptographic salt, hashed via HMAC-SHA256 (using a mandatory `NEXUS_SERVER_PEPPER`), and stored in SQLite. The FastAPI middleware `verify_api_key` was refactored to query this SQLite registry, enforcing strict fail-closed behavior if the pepper is missing in production or validation fails. Finally, we introduced a `RequestContext` domain object to propagate the `tenantId`, `actor`, and `scope` from the API boundary down to the MCP server tools.

## 4. Status
ACCEPTED

## 5. Consequences
**Improved:** 
- Strict multi-tenancy propagation at the MCP tool level.
- Keys are no longer stored in plain text (HMAC-SHA256 hashed).
- Complete elimination of production fallback bypasses.
**Worsened:** 
- Slight overhead for SQLite query on every API request.
**Debt Created:** 
- Legacy `.env` API keys will need to be explicitly migrated into the DB via a bootstrap script.

## 6. Alternatives Considered
- **Redis for Auth Cache:** Rejected due to added infrastructure complexity for the current scale, though SQLite is fully capable of handling the read load. 
- **JWTs instead of API Keys:** Rejected to maintain backwards compatibility with existing clients that expect the `X-API-Key` header model.

## 7. Evidence
- **[verified 2026-06-09]** SQLite DB verification enforces strict `NEXUS_SERVER_PEPPER` presence via fail-close check (`RuntimeError` thrown in python, `Error` in TS).
- **[verified 2026-06-09]** MCP `withRequestSchema` and internal core properly wraps tools to expect the incoming RequestContext.
- Tests across Python (`pytest -v`) and TypeScript (`vitest`) pass flawlessly.

## 8. Owner
Eidolon-V / Operator

## 8b. Known Debts (PATTERN-DEBT)
PATTERN-DEBT entries introduced or affected by this change:
  - PATTERN-DEBT-api-key-migration: OPEN — 1

## 9. Next Cycle Trigger
When legacy environment configurations are deprecated, OR when a multi-tenant client requests dynamic key generation via the API.

## 10. Cycle Retrospective
- **Assumption proved wrong:** Assuming the `dummyCtx` hardcoded fallback was a bug; it is actually a required phase-2 sidecar pattern constraint before full dynamic routing.
- **Surprised by:** The legacy FastAPI middleware had a silent `_VALID_API_KEYS` fallback even when DB connection failed. This was an intense STRIDE vulnerability that VHEATM accurately identified.
- **Design differently:** Would implement an in-memory cache for `AuthRegistry` read operations to bypass SQLite for repetitive high-frequency requests.
- **Debt created:** API keys existing in legacy `.env` must be explicitly migrated.
- **Next cycle signal:** Watch for connection exhaustion if SQLite file locking starts contending under parallel heavy load.
