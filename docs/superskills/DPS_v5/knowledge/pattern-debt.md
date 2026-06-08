# Pattern Debt Registry

Source authority: managed DPS knowledge. Canonical-impacting debt must also be represented in `BLUEPRINT.md` or `ADR.md`.

Schema: `PD-YYYYMMDD-NNN | status | severity | area | pattern | evidence | impact | next action | canonical ref`

<!-- ENTRIES BELOW - do not delete, update status field instead -->

| ID | Status | Severity | Area | Pattern | Evidence | Impact | Next action | Canonical ref |
|---|---|---|---|---|---|---|---|---|
| PD-20260608-001 | open | medium | Frontend Dashboard | Operator-visible metadata drift | `apps/frontend/src/App.tsx` shows `v0.1.0`; strategies text says `30+`; README/repo claims newer runtime and 74 strategies | operator confusion and DPS/runtime mismatch | align UI text with DPS/runtime package truth during Phase 5 | ADR-006, BLUEPRINT Phase 5 |
| PD-20260608-002 | open | medium | Regime Engine packaging | Duplicate package paths | both `packages/regime-engine` and `packages/regime_engine` exist | tests/imports may validate a different module path than runtime | decide compatibility strategy or consolidate path during Phase 4 | BLUEPRINT Phase 4 |
| PD-20260608-003 | open | medium | Frontend modules | Page source coupling by re-export | `BacktestPage.tsx` and `SettingsPage.tsx` re-export from `StrategiesPage.tsx` | unrelated edits can break pages and review ownership | split page components or explicitly keep as accepted coupling | ADR-006 |
| PD-20260608-004 | watch | high | Execution safety | Adapter reference-price dependency | Trust Bridge risk sizing needs reference price; pipeline fetches ticker or uses explicit price | missing price can block or mis-size risk if not tested | keep negative tests for missing/invalid price and adapter failure | ADR-003 |
| PD-20260608-005 | watch | high | Production config | Secret-dependent boot safety | API/MCP require API key, CORS, HMAC, encryption key in production modes | permissive defaults could expose runtime surfaces | keep config failure tests and deployment checklist current | ADR-004 |
| PD-20260608-006 | watch | medium | External dependencies | Optional Redis fallback | API rate limiting can fall back to in-memory | multi-instance deployment loses global rate-limit guarantees | revisit Redis as required dependency for distributed deployment | ADR-004, ADR-005 |
| PD-20260608-007 | closed | medium | Superskills paths | Legacy root write targets | old root-level superskills files moved under `DPS_v5/knowledge` and `governance`; legacy ADR moved to archive | active SSOT was fragmented | active paths now use DPS workspace; keep scans in verification | ADR-001 |
