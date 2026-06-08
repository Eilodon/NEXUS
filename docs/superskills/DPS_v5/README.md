# DPS v5 - NEXUS Primary SSOT

### NEXUS Trading · v5.0 · compatible with: [README v5.0, CONTRACTS v5.0, BLUEPRINT v5.0, ADR v5.0]

**DPS VERSION:** `5.0`  
**DPS PROFILE:** `DPS-Standard`  
**DPS STATUS:** `LIVING-SPEC`  
**PROMOTED BY:** ybao + Codex  
**PROMOTED AT:** 2026-06-08  
**PROMOTION BASIS:** repository inspection, FastAPI/MCP/trust-bridge code analysis, Super Skills path migration, DPS sync/check/lint evidence  
**CURRENT AUTHORITY:** `DPS`

---

## 0. Purpose

DPS v5 is now the primary Single Source of Truth for NEXUS and for the superskills operating layer. It owns project lifecycle rules, canonical contracts, architecture decisions, implementation build order, and agent-facing generated projections.

NEXUS is a regime-adaptive AI trading platform. It classifies market regime, selects compatible strategies, gates trade intent through a trust bridge, exposes API/MCP/operator surfaces, and preserves auditable state.

## 0.1 Authority Model

Canonical core files are authoritative:

| Canonical file | Owns |
|---|---|
| `README.md` | DPS lifecycle, authority, agent mode routing, SSOT rules |
| `CONTRACTS.md` | Schemas, invariants, API/MCP contracts, error registry, external contracts |
| `BLUEPRINT.md` | Architecture, components, data flows, dependency fitness, build order |
| `ADR.md` | Accepted architecture decisions and living decision history |

Managed DPS workspace artifacts are writable by superskills but subordinate to the canonical core:

| Area | Path | Purpose |
|---|---|---|
| Lifecycle drafts | `lifecycle/drafts/` | Specs and design drafts before promotion |
| Lifecycle plans | `lifecycle/plans/` | Implementation plans and task breakdowns |
| Lifecycle audits | `lifecycle/audits/` | VHEATM, specialist, and risk audit evidence |
| Lifecycle handoffs | `lifecycle/handoffs/` | Session handoff snapshots |
| Lifecycle reviews | `lifecycle/reviews/` | Review findings and closure notes |
| Knowledge | `knowledge/` | Context, pattern debt, QBR calibration, compound wiki |
| Governance | `governance/` | Constitution, KB index, integration notes, init marker |
| Archive | `archive/legacy-*` | Read-only migration history from pre-DPS superskills paths |
| Generated | `.agent/`, `.dps/`, `DPS_INDEX.yml` | Tool-generated projections only |

Authority rule: if a managed artifact conflicts with `README.md`, `CONTRACTS.md`, `BLUEPRINT.md`, or `ADR.md`, the canonical core wins. Update the canonical core first, then run `./tools/dps.py sync && ./tools/dps.py check`.

## 0.2 Superskills Read/Write Contract

Superskills must use this routing:

| Superskill need | Read first | Write target |
|---|---|---|
| Current project context | `DPS_INDEX.yml`, `.agent/CONTEXT.md`, `BLUEPRINT.md` | `knowledge/CONTEXT.md` only for supplemental memory |
| Architecture decision | `ADR.md`, `BLUEPRINT.md`, `CONTRACTS.md` | append a new section to `ADR.md` |
| Implementation plan | `BLUEPRINT.md` Section 8, `.agent/TASKS.md` | `lifecycle/plans/` |
| Draft spec | canonical core + relevant managed knowledge | `lifecycle/drafts/` |
| Audit report | `CONTRACTS.md`, `BLUEPRINT.md`, `ADR.md` | `lifecycle/audits/` |
| Pattern debt | `knowledge/pattern-debt.md`, `ADR.md` | `knowledge/pattern-debt.md`; canonical-impacting debt also gets an ADR or Blueprint note |
| Session handoff | `.agent/CONTEXT.md`, current git diff | `lifecycle/handoffs/` |
| Knowledge compounding | `ADR.md`, `knowledge/compound-wiki.md` | `knowledge/compound-wiki.md`; canonical lessons update core files |

Legacy paths such as `docs/superskills/specs`, `docs/superskills/plans`, `docs/superskills/adrs`, and root-level superskills knowledge files are no longer active write targets.

## 1. DPS Lifecycle

| Status | Meaning | Allowed action |
|---|---|---|
| `DRAFT` | Template or incomplete project facts | Research, critique, fill gaps |
| `PROOF-READY` | Complete enough for stress test | Audit and validation only |
| `APPROVED-SSOT` | Approved static project SSOT | Implement from DPS |
| `IMPLEMENTATION-ACTIVE` | Build cycle currently executing | Implement and update DPS on drift |
| `LIVING-SPEC` | Production-like SSOT maintained with code | Implement, review, audit, and reconcile drift |
| `SUPERSEDED` | Replaced by a newer DPS | Read-only historical reference |

Current status is `LIVING-SPEC`: implementation is allowed, but any architecture-relevant drift must be reconciled into the canonical core before being treated as accepted.

## 2. Agent Mode Routing

**Load profile theo mode:**

| Agent mode | Load first |
|---|---|
| `design-review` | `README.md`, `BLUEPRINT.md` Section 1/2/3, `ADR.md` |
| `implementation` | `CONTRACTS.md`, `BLUEPRINT.md` Section 5/8, `.agent/TASKS.md` |
| `refactor` | `BLUEPRINT.md` Component Registry, `CONTRACTS.md` invariants, `ADR.md` impact radius |
| `bugfix` | `CONTRACTS.md` Error Registry, relevant component spec, tests, pattern debt |
| `architecture-change` | `BLUEPRINT.md` System Intent, Scope Boundary Log, `ADR.md` |
| `dependency-change` | `BLUEPRINT.md` Dependency Fitness Registry, `CONTRACTS.md` External Contracts, `ADR.md` |

---

## 3. Canonical Ownership Rules

1. Contracts change before code when schema, API, MCP tool output, error semantics, or invariant behavior changes.
2. Blueprint changes before code when component boundaries, dependencies, data flow, state ownership, or build order changes.
3. ADR changes before or with code when a durable architectural decision is introduced, reversed, or materially narrowed.
4. Managed knowledge files can record observations, but they cannot override canonical files.
5. Generated sidecars must not be edited by hand.
6. Super Skills must write active lifecycle artifacts under `docs/superskills/DPS_v5/` only.

## 4. Change Classification Protocol

| Classification | Examples | Required DPS action |
|---|---|---|
| Schema | response shape, enum, DB table, MCP tool args | update `CONTRACTS.md`, sync, tests |
| Component | ownership, boundary, runtime surface | update `BLUEPRINT.md`, sync, tests |
| Decision | accepted tradeoff, dependency, safety policy | append `ADR.md`, sync |
| Lifecycle | plan, draft, audit, handoff | write under `lifecycle/` |
| Knowledge | gotcha, debt, glossary, calibration | write under `knowledge/` |
| Generated | `.agent`, `DPS_INDEX.yml`, lockfile | run `./tools/dps.py sync` |

## 5. DPS Smell Indicators

❌ Code defines a schema or error shape not present in `CONTRACTS.md`.  
❌ A component exists in code but not in `BLUEPRINT.md` Section 2 and Section 5.  
❌ A dependency or external service appears without dependency-fitness coverage.  
❌ Superskills write active output outside `docs/superskills/DPS_v5/`.  
❌ API/MCP behavior changes without matching tests and generated DPS sync.  
❌ A trading path can execute without trust-bridge, safe-mode, or emergency-stop checks.  
❌ A production boot path accepts missing API keys, CORS origins, HMAC secret, or encryption key.  
❌ UI/operator text advertises capabilities that diverge from backend/package truth.

## 6. Verification Commands

Run these after every canonical DPS edit:

```bash
cd docs/superskills/DPS_v5
./tools/dps.py sync
./tools/dps.py check
./tools/dps.py lint --strict --project-mode
```

Run these after code changes that touch runtime behavior:

```bash
pnpm typecheck
pnpm test
python -m pytest
```

## 7. Current Known DPS Risks

| Risk | Evidence | DPS owner |
|---|---|---|
| Frontend metadata drift | UI shows `v0.1.0` and strategy count text while MCP runtime reports `0.4.0` and README claims 74 strategies | `BLUEPRINT.md` UI component, `knowledge/pattern-debt.md` |
| Duplicate regime package paths | `packages/regime-engine` and `packages/regime_engine` both exist | `BLUEPRINT.md` dependency/component notes |
| Production secret dependency | API, MCP, webhook, and encryption flows require explicit env setup | `CONTRACTS.md` invariants |
| External provider uncertainty | Exchange, market data, LLM, Redis, Prometheus/Grafana availability depends on deployment | `CONTRACTS.md` external contracts |

## 8. Generated Projection Policy

`DPS_INDEX.yml`, `.agent/*.md`, and `.dps/DPS_LOCK.yml` are generated from canonical files. They are optimized for agents and tooling, not for human authorship. When stale, run `./tools/dps.py sync`; do not patch them directly.
