---
SPEC_APPROVED: true
---

# NEXUS Phase 2 — Contract, Auth, and Tenant Isolation

**Goal:** Implement Phase 2 of the production fix report to ensure explicit tenant isolation, a unified key registry, and a canonical API client.
**Context:** Phase 1 (Safety Freeze) is complete. Phase 2 focuses on hardening the auth/tenant boundary to prevent cross-tenant data leaks and standardize service-to-service communication.

## Requirements

1. **Canonical API Client (`packages/api-contract`)**:
   - Create `packages/api-contract` package.
   - Generate `openapi.json` from FastAPI.
   - Generate `types.ts` from `openapi.json` using `openapi-typescript`.
   - Implement `NexusApiClient` wrapper in TypeScript.
   - Replace manual `fetchJson` calls in MCP server and frontend with the generated client.
   - Add Internal API Key header for service-to-service calls.

2. **Unified API Key Registry**:
   - Create SQLite table `api_keys` (key_id, key_hash, tenant_id, actor, scope, status, expires_at, created_at, last_used_at).
   - Generate and verify keys using HMAC-SHA256.
   - Update FastAPI auth dependency to check this table instead of `.env`.
   - Update `.env.example` mapping.

3. **Tenant Isolation (RequestContext)**:
   - Define `RequestContext` in `packages/toolkit` or `mcp-server`.
   - Update MCP tool signatures to require `RequestContext` instead of just using `ctx.tenantId`.
   - Enforce `tenantId` parameter in DB functions.

4. **Tenant-safe Persistence**:
   - Ensure all DB calls pass the explicit `tenantId` from `RequestContext`.


## Risk Assessment (audit-design)
<!-- audit-design: DO NOT DUPLICATE — update this section, do not append a second one -->
<!-- last-run: 2026-06-08 | trigger: NORMAL -->

**Tier:** 3 | **Date:** 2026-06-08

### Failure Modes
1. Cross-Tenant Request Forgery — HIGH — Mitigation in plan: YES (RequestContext enforcement across all DB functions).
2. Key Exfiltration via Logging — HIGH — Mitigation in plan: NO (Need to ensure API keys are masked when logging central registry checks).
3. Openapi Typesync Drift — MED — Mitigation in plan: YES (using openapi-typescript).

### Layer Signals
L1 Logic: Will tenant fallback logic be safely removed without breaking backwards compatibility?
L3 Data: SQLite `api_keys` schema migration — what happens to active sessions during deployment?
L4 Integration: How will MCP server handle FastAPI 401s if key hashes fail?
L5 Security: API keys hashed with HMAC-SHA256, but what is the salt/pepper strategy?
L7 Cross-cutting: Multi-tenant data segregation (L7.11) is the core feature.

### Assumptions to Verify
- **ASSUMED:** FastAPI OpenAPI generation script handles all auth security schemas correctly.
- **ASSUMED:** MCP Tools can inject RequestContext without rewriting the entire core tool wrapper architecture.

### Abductive Hypotheses
Abductive 1: The MCP server crashes globally if the internal API key is misconfigured, causing all tenants to lose access.
Abductive 2: A race condition during API key rotation leaves a window where both old and new hashes are rejected.

### Gate Result
<!-- PASS | PASS WITH FLAGS | HOLD -->
PASS WITH FLAGS — proceed; writing-plans MUST include mitigation for HIGH findings (Key Exfiltration, SQLite migration strategy).
