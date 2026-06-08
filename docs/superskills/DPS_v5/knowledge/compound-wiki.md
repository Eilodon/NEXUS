# Compound Wiki - NEXUS

Managed DPS knowledge extracted from this cycle. Canonical truth remains in the DPS core files.

## 2026-06-08 - DPS v5 Promotion

### Lesson

A project-level DPS should not only contain canonical docs. It also needs managed lifecycle folders for drafts, plans, audits, handoffs, reviews, and knowledge, otherwise superskills will keep writing to older root paths.

### Applied Rule

When a superskill writes durable project memory, decide whether the target is canonical, managed, archive, or generated:

| Target class | Rule |
|---|---|
| canonical | edit `README.md`, `CONTRACTS.md`, `BLUEPRINT.md`, or `ADR.md` |
| managed | write under `lifecycle/`, `knowledge/`, or `governance/` |
| archive | read-only migration reference under `archive/` |
| generated | run `./tools/dps.py sync` |

### Reusable Pattern

For architecture-heavy agent workflows, make the documentation tool emit both human-readable sidecars and a machine-readable index that includes managed artifact locations. This lets skills query the same authority map without hardcoding old paths.

## 2026-06-08 - NEXUS Runtime Shape

### Lesson

NEXUS has two safety-critical pivots: Ref<RegimeResult> controls strategy/risk posture, and Trust Bridge controls whether a proposal can reach an exchange adapter. Any feature bypassing either pivot is architecture-relevant.

### Reusable Review Prompt

Before changing trading behavior, ask:

1. Does this change modify Ref<RegimeResult>, Ref<StrategyRecommendResponse>, Ref<TradeProposal>, or Ref<BridgeDecision>?
2. Can this path execute without safe mode, emergency pause, autonomy, tenant scope, and Trust Bridge checks?
3. Does a failure produce a named error code in `CONTRACTS.md`?
4. Is there audit or metric evidence for the path?

## Terms To Reuse

- canonical core
- managed artifact
- generated projection
- regime root signal
- trust-gated execution
- operator dashboard only
- local durable state
