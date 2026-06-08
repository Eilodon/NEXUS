# QBR Calibration - NEXUS

Managed DPS calibration file. Use this to keep future reviews honest about confidence, risk, and stale assumptions.

## Current Calibration Snapshot

| Date | Area | Confidence | Calibration note | Recheck trigger |
|---|---|---|---|---|
| 2026-06-08 | DPS primary SSOT | high | Canonical and managed structure is explicit; superskills paths were mechanically updated and should be path-scanned after changes | old renamed namespace or legacy `docs/superskills/specs/plans/adrs` path appears |
| 2026-06-08 | Regime contracts | medium | Contracts were inferred from detector/API/frontend/trust code, but full test suite evidence still needs to be rerun after code changes | detector/API response field changes |
| 2026-06-08 | Trading safety | high | Trust Bridge gates are explicit in code and ADR, but safety depends on negative tests staying current | new execution tool or adapter added |
| 2026-06-08 | External dependencies | medium | Redis, exchange APIs, market data, LLM providers, Prometheus/Grafana are deployment-dependent | production deployment topology changes |
| 2026-06-08 | Frontend truth | medium | UI drift is identified and tracked, not fixed in this DPS-only cycle | Phase 5 starts or dashboard becomes hosted/multi-user |

## Review Heuristics

- Treat any direct exchange adapter call as suspicious until Trust Bridge evidence is shown.
- Treat any new API/MCP output shape as contract drift until `CONTRACTS.md` and generated sidecars are updated.
- Treat any external provider that affects live trading as dependency-fitness material.
- Treat generated `.agent` files as stale until `./tools/dps.py check` passes after canonical edits.
- Treat frontend text as operational communication, not decoration, when it describes version, strategy count, execution safety, or API connectivity.

## Quarterly Recheck Queue

| Item | Owner | Next review basis |
|---|---|---|
| Duplicate regime package path | Regime Engine | decide compatibility vs consolidation |
| SQLite as durable state | Toolkit State Store | revisit if multi-node deployment appears |
| Browser localStorage API key | Frontend Dashboard | revisit if hosted operator UI appears |
| Redis optional fallback | API Service | revisit if multiple API instances appear |
| LLM routing optionality | MCP Server | revisit if intelligence becomes execution-critical |
