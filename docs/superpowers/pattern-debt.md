# Global Trauma Registry (Pattern Debt)

This registry acts as the immune system for the NEXUS Architecture. All structural failures, near-misses, and architectural anti-patterns discovered during development must be documented here to prevent recurrence.

## PATTERN-DEBT-fetch-auth-bypass
**Status:** OPEN
**Created:** 2026-06-09
**Description:** Internal service-to-service calls (e.g. MCP to FastAPI) using `fetchJson` were historically dropping auth credentials, leading to silent `401 Unauthorized` and `404 Not Found` (due to missing tenant context).
**Root Cause:** Lack of a Canonical API Client. Developers manually concatenated URLs and omitted `X-API-Key`.
**Resolution Trigger:** When Phase 2 generates the `api-contract` npm package and Replaces ALL manual `fetch` calls with `NexusApiClient`.

## PATTERN-DEBT-implicit-safety-clearance
**Status:** OPEN
**Created:** 2026-06-09
**Description:** The `nexus_set_autonomy` tool previously cleared the `Emergency Stop` state silently when upgrading autonomy. This is a fatal bypass of the Fail-Closed security architecture.
**Root Cause:** Convenience over safety. Tool attempted to automatically unblock the system without human verification.
**Resolution Trigger:** When `TradingPipeline` is refactored to require explicit two-factor human approval for `clearEmergencyStop`.
