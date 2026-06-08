# CONTEXT.md - NEXUS Domain Knowledge

Source authority: `docs/superskills/DPS_v5/` canonical core. This file is managed knowledge, not canonical truth. If it conflicts with `README.md`, `CONTRACTS.md`, `BLUEPRINT.md`, or `ADR.md`, canonical wins.

## Ubiquitous Language

**DPS**: Primary SSOT workspace for project lifecycle, contracts, architecture, ADRs, superskills artifacts, and generated agent projections. Source: ADR-001.

**Regime**: Market state classification (`trending_up`, `trending_down`, `ranging`, `high_volatility`, `low_volatility`, `transitioning`, `unknown`) that drives strategy and risk posture. Source: ADR-002.

**RegimeResult**: Runtime contract containing regime, confidence, signals, strategy filter, risk multiplier, pause state, and tradeability. Source: CONTRACTS.

**Trust Bridge**: Execution gate that evaluates proposal expiry, regime, suitability, confidence, risk limits, emergency pause, and autonomy before any exchange adapter call. Source: ADR-003.

**Safe Mode**: MCP runtime configuration that blocks execution-affecting tools even before Trust Bridge approval. Source: ADR-004.

**Pending Proposal**: Trade proposal stored temporarily for confirmation or approval; expires within 5 minutes. Source: CONTRACTS and ADR-003.

**Managed Artifact**: DPS workspace file under `lifecycle/`, `knowledge/`, or `governance/`; writable by superskills but subordinate to canonical core. Source: ADR-001.

## Architectural Decisions

- [2026-06-08] DPS v5 is the primary SSOT for NEXUS and superskills. Active superskills writes belong under `docs/superskills/DPS_v5/`. Source: ADR-001.
- [2026-06-08] Regime classification is the root signal for strategy and risk posture. Source: ADR-002.
- [2026-06-08] Trade execution must pass through Trust Bridge gating. Source: ADR-003.
- [2026-06-08] MCP and API runtime surfaces are guarded by explicit capability, auth, and production config. Source: ADR-004.
- [2026-06-08] SQLite-backed state and audit stores remain the local durable runtime foundation. Source: ADR-005.
- [2026-06-08] Frontend dashboard is an operator view and current UI truth drift is tracked debt. Source: ADR-006.

## Domain Gotchas

- [2026-06] Frontend visible version and strategy count can diverge from runtime/package truth. Why it matters: operator-facing claims can mislead users about platform maturity and available strategies.
- [2026-06] `packages/regime-engine` and `packages/regime_engine` both exist. Why it matters: imports, tests, and packaging may accidentally validate one path while runtime uses another.
- [2026-06] Browser localStorage is used for operator API key convenience. Why it matters: acceptable for local operator use, not enough for hosted multi-user auth.
- [2026-06] Redis is optional and rate limiting falls back to in-memory. Why it matters: multi-instance deployment needs a stronger global limit story.
- [2026-06] LLM intelligence is optional and must not become an execution authority without a new ADR. Why it matters: output validation, prompt injection, and quota failures must remain non-trading blockers.

## Current Working Map

| Area | Primary source |
|---|---|
| Lifecycle status and superskills paths | `README.md` |
| Runtime schemas and errors | `CONTRACTS.md` |
| Component boundaries and build order | `BLUEPRINT.md` |
| Durable decisions | `ADR.md` |
| Agent projections | `.agent/*.md`, generated from canonical core |
| Knowledge memory | `knowledge/*.md` |
