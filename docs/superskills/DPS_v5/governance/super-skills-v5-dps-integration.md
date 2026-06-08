# Super Skills v5 — DPS v5 Integration Design
> Research & upgrade proposal · Dành cho: super-skills-v4.6 × DPS_v5_audit_fixed_verified
> Compiled after full read of both codebases · June 2026

---

## 1. Tại sao tích hợp?

Hai hệ thống giải quyết **hai nửa khác nhau của cùng một vấn đề**:

| Layer | DPS v5 | Super Skills v4.6 |
|---|---|---|
| **Thế mạnh** | Spec architecture — *cái gì cần build, tại sao, và có đúng không* | Coding discipline — *làm thế nào để build đúng và học từ nó* |
| **Yếu điểm** | Không có TDD gate, không có QBR scoring, không có coding feedback loop | Spec format không có type safety, lifecycle status thô (chỉ `SPEC_APPROVED: true`), ADR format thiếu CONFIDENCE/VOLATILITY/IMPACT RADIUS |
| **Output cuối** | Proof-ready architecture artifact | Compounding knowledge base từ production evidence |

**Kết luận:** DPS v5 = pre-code spec layer. Super Skills = during/post-code discipline layer. Tích hợp tạo ra pipeline đầy đủ: **Intent → Proof → Build → Learn → Better Intent**.

---

## 2. Mapping khái niệm

### Điểm tương đồng (mapping 1-1)

| Khái niệm DPS v5 | Tương đương Super Skills v4.6 | Ghi chú |
|---|---|---|
| `PROOF-READY` status | `SPEC_APPROVED: true` flag | DPS richer hơn — có checklist và blocker tracking |
| `APPROVED-SSOT` | `SPEC_APPROVED: true` (sau audit-design PASS) | Cần phân biệt rõ hơn |
| Arc 1 — Proof at t=0 | `audit-design` VHEATM FAST | DPS không prescribe method — `audit-design` là implementation của Arc 1 |
| Arc 2 — Living Proof | `knowledge-compound` + `audit-distill` | Knowledge-compound feeds Learning Loop; audit-distill feeds Smell Indicators |
| ADR trong ADR.md | ADR trong `docs/superskills/DPS_v5/archive/legacy-adrs/` | DPS format richer: CONFIDENCE, VOLATILITY, IMPACT RADIUS |
| BLUEPRINT Section 8 (build order) | `writing-plans` plan document | Hoàn toàn tương đương — cần sync |
| SYSTEM INTENT block | `brainstorming` goal section | DPS structured hơn với ASSUMING/WILL_DRIFT_IF/ANTI-REQUIREMENTS |
| CONTRACTS.md schemas | Schema definitions trong spec | Super Skills không có type-safety layer riêng — đây là DPS gap fill quan trọng nhất |
| Dependency Fitness Registry | (không tồn tại) | Khái niệm mới cho Super Skills |
| `.agent/` sidecars | `install/CLAUDE.md` | DPS generated; Super Skills static |
| Change Classification Protocol | (implicit trong adr-commit) | Cần explicit hóa |
| Spec Compaction Rule | (không tồn tại) | Khái niệm mới — living spec không phình |

### Điểm Super Skills không có nhưng cần:

1. **Structured contract layer** — hiện tại schemas sống trong spec text bình thường, dễ drift
2. **Lifecycle status** — `SPEC_APPROVED: true` quá coarse, không distinguish DRAFT / PROOF-READY / APPROVED-SSOT / LIVING-SPEC
3. **ADR rigor** — thiếu CONFIDENCE, VOLATILITY, IMPACT RADIUS, LAST CONFIRMED
4. **Change Classification** — khi code conflict với spec, không có protocol rõ để decide
5. **Dependency Fitness** — library decisions không được track như architecture decisions

### Điểm DPS không có nhưng cần (Super Skills fill):

1. **TDD discipline** — DPS không nói gì về cách implement
2. **QBR/M.AT scoring** — không có risk scoring per-task
3. **VHEATM pattern debt** — không track systematic bug classes
4. **Specialist review protocol** — STRIDE/OWASP/ATAM routing
5. **Evidence tiers (T1-T4)** — completion claims không có standard
6. **Cognitive load circuit breaker** — 3+ fix commits → systematic-debugging
7. **Compounding wiki** — cycle learnings không accumulate automatically

---

## 3. Integration Architecture

### Pipeline tích hợp

```
domain-alignment
       │
       ▼
brainstorming ────────────────────────────────►  SYSTEM INTENT block (DPS draft)
       │                                          CONTRACTS.md draft (schemas)
       ▼
   dps-init  ◄── NEW SKILL                        Elevates spec → DPS DRAFT structure
       │
       ▼
 audit-design  ─── Enhanced: runs Arc 1 ──────►  DPS: DRAFT → PROOF-READY
       │           + VHEATM FAST on BLUEPRINT     (on PASS/PASS WITH FLAGS)
       │           + CONTRACTS single-definition check
       │           + Broken Ref<X> check
       ▼
  dps-promote ◄── NEW SKILL                       PROOF-READY → APPROVED-SSOT
       │          (checklist gate)
       ▼
 writing-plans ── Enhanced: reads DPS §8 ──────►  Plan imports from BLUEPRINT §8
       │          or populates it                  or writes back to §8
       ▼
task-risk-score ─ Feeds Component Registry ────►  Updates DPS Component Risk profile
       │
       ▼
   [Execute: TDD discipline skills unchanged]
       │
       ▼
  adr-commit ──── Enhanced ADR format ──────────►  Appends to DPS ADR.md
       │          CONFIDENCE/VOLATILITY/IMPACT     Runs dps.py sync
       │          CHANGE CLASSIFICATION            DPS → IMPLEMENTATION-ACTIVE
       ▼
knowledge-compound ─ Enhanced ─────────────────►  Feeds DPS Learning Loop (Arc 2)
       │              (new extraction category)    Updates LAST CONFIRMED on ADRs
       ▼
 audit-distill ──── Enhanced ───────────────────►  Maps to DPS Smell Indicators
                    (maps findings to DPS)         DPS → LIVING-SPEC
```

### Phân cấp thẩm quyền

```
DPS canonical files     ← Hand-edited truth (CONTRACTS, BLUEPRINT, ADR, README)
       │ canonical wins on conflict
       ▼
.agent/ sidecars        ← Generated projections (dps.py sync)
       │
       ▼
Super Skills KB         ← compound-wiki, CONTEXT.md, pattern-debt (unchanged)
       │
       ▼
Skills/SKILL.md Gotchas ← Accumulated cycle knowledge (unchanged)
```

---

## 4. Skills cần tạo mới

### 4.1 `dps-init` ← New Skill

**Vị trí trong registry:** TECHNIQUE (Design & Planning) — sau `brainstorming`, trước `audit-design`

**Trigger:** Sau khi `brainstorming` set `SPEC_APPROVED: true`, khi user muốn promote spec thành DPS structure. Cũng usable standalone khi khởi tạo DPS cho project mới.

**Tóm tắt logic:**
```
1. Đọc brainstorming spec đã được approve
2. Tạo DPS directory: docs/superskills/DPS_v5/
3. Populate SYSTEM INTENT từ brainstorming spec goal + constraints
4. Scaffold CONTRACTS.md từ schema definitions tìm được trong spec
5. Scaffold BLUEPRINT.md Section 1 (SYSTEM OVERVIEW) từ architecture section của spec
6. Scaffold ADR.md template
7. Copy tools/dps.py từ framework
8. Generate initial .agent/ sidecars (dps.py sync)
9. Set DPS STATUS = DRAFT
10. Commit
```

**Output SKILL.md skeleton:**

```markdown
---
name: dps-init
description: Use after brainstorming SPEC_APPROVED=true to elevate spec into DPS structure. Creates CONTRACTS.md, BLUEPRINT.md, ADR.md canonical files from approved spec. Also usable standalone to initialize DPS for a new project.
---

# DPS-Init — Elevate Spec to DPS Structure

**Register: TECHNIQUE**
**Goal:** Convert approved brainstorming spec into DPS canonical files.
**Constraints:** SPEC_APPROVED must be true. Do not run if DPS already initialized.
**Adapt:** extraction depth to spec quality — sparse spec needs more scaffolding prompts.

**Announce:** "Using dps-init to promote spec to DPS structure."

---

## Pre-Check

```bash
# Confirm spec approved:
grep "SPEC_APPROVED: true" docs/superskills/DPS_v5/lifecycle/drafts/*.md 2>/dev/null | tail -1

# DPS already initialized?
ls docs/superskills/DPS_v5/ 2>/dev/null && echo "⚠️  DPS already initialized — run dps-promote instead"

# tools/dps.py available?
ls tools/dps.py 2>/dev/null || echo "⚠️  Missing dps.py — copy from framework"
```

---

## Step 1: Create DPS Directory

```bash
mkdir -p docs/superskills/DPS_v5/.agent docs/superskills/DPS_v5/.dps docs/superskills/DPS_v5/tools
# Copy dps.py from skills framework:
cp ~/.claude/skills/dps-tools/dps.py docs/superskills/DPS_v5/tools/dps.py
```

## Step 2: Scaffold SYSTEM INTENT Block

Read approved spec. Extract/map:
- PROBLEM: from spec "Goal" or "Problem" section
- FOR: from spec "Users" or "Stakeholders" section
- ASSUMING: from spec assumptions — if none explicit, surface 2-3 key assumptions
- WILL_DRIFT_IF: ask user if not in spec ("When would these assumptions become wrong?")
- NON-GOALS: from spec "Out of scope" or infer from scope boundaries
- ANTI-REQUIREMENTS: surface from spec; ask if none explicit

## Step 3: Scaffold CONTRACTS.md

Read spec. Find any:
- Data model definitions / schemas
- API request/response shapes
- Enum/type definitions
- Error codes

Map each into CONTRACTS.md Section 3 schema block with `<!-- dps:id=schema.X -->` marker.
Note: use `Ref<X>` in BLUEPRINT for any schema defined here — never duplicate.

## Step 4: Scaffold BLUEPRINT.md

Map from spec:
- Architecture → SYSTEM OVERVIEW ASCII diagram
- Components → Component Registry table (Section 2)
- Data flow → Data Flow section (Section 3)
- State machine → Section 4 (if stateful components exist)
- Phase plan → Section 8 (Build Order) — from writing-plans if already done
- Success criteria → SUCCESS CRITERIA block (Section 1)

## Step 5: Scaffold ADR.md

Create initial ADR-001 for the primary architecture decision (the one that determines the whole approach).
Use DPS ADR format (see Section 6 below).

## Step 6: Generate Sidecars

```bash
cd docs/superskills/DPS_v5/
python3 tools/dps.py sync
python3 tools/dps.py check
```

## Step 7: Set Status

In all 4 canonical files, set:
```
DPS STATUS: DRAFT
```

## Step 8: Commit

```bash
git add docs/superskills/DPS_v5/
git commit -m "dps: initialize DPS structure from <spec-slug> [dps-init]"
```

**Next step:** `audit-design` (reads DPS BLUEPRINT.md if DPS present)

---

## Gotchas — Observed Failure Points
<!-- Populated by knowledge-compound after cycles where this skill underperformed -->
```

---

### 4.2 `dps-promote` ← New Skill

**Vị trí trong registry:** TECHNIQUE (Design & Planning) — sau `audit-design`, trước `writing-plans` (hoặc sau `adr-commit` để → LIVING-SPEC)

**Trigger:** Khi DPS cần advance lifecycle status. `audit-design` PASS → `dps-promote` từ DRAFT sang PROOF-READY. User review → `dps-promote` từ PROOF-READY sang APPROVED-SSOT. Sau implementation → sang LIVING-SPEC.

**Output SKILL.md skeleton:**

```markdown
---
name: dps-promote
description: Use to advance DPS lifecycle status — from DRAFT to PROOF-READY, PROOF-READY to APPROVED-SSOT, or IMPLEMENTATION-ACTIVE to LIVING-SPEC. Runs promotion checklist before advancing.
---

# DPS-Promote — Lifecycle Gate Management

**Register: TECHNIQUE**
**Goal:** Advance DPS status with evidence-backed checklist.
**Constraints:** Each promotion has a gate — cannot skip. DRAFT can never be implementation authority.

---

## Pre-Check

```bash
# Current status:
grep "DPS STATUS" docs/superskills/DPS_v5/README.md docs/superskills/DPS_v5/BLUEPRINT.md 2>/dev/null | head -4
```

---

## Promotion Paths

### DRAFT → PROOF-READY

Run only if `audit-design` returned PASS or PASS WITH FLAGS.

Gate checklist:
```
[ ] SYSTEM INTENT block filled (no {{placeholders}})
[ ] CONTRACTS.md has all schemas defined (no {{FILL-IN}})
[ ] All Ref<X> in BLUEPRINT.md resolve to CONTRACTS.md
[ ] SUCCESS CRITERIA filled (≤ 3 measurable signals)
[ ] Build order in Section 8 has no circular dependency
[ ] audit-design gate result = PASS or PASS WITH FLAGS (not HOLD)
[ ] Proof Handoff Snapshot filled in BLUEPRINT.md
```

Action:
```bash
# Update status in all 4 canonical files:
python3 docs/superskills/DPS_v5/tools/dps.py sync  # generates sidecars
python3 docs/superskills/DPS_v5/tools/dps.py check # verifies consistency
git add docs/superskills/DPS_v5/
git commit -m "dps: promote DRAFT → PROOF-READY [dps-promote]"
```

### PROOF-READY → APPROVED-SSOT

Run after user/reviewer sign-off on promotion.

Gate: Proof Handoff Interface — all blocking targets must be PASS.
Record in README.md Promotion Record block.

Action: update status + commit (as above, different message).

### APPROVED-SSOT → IMPLEMENTATION-ACTIVE

Trigger: `adr-commit` runs. Auto-promote when implementation begins.

### IMPLEMENTATION-ACTIVE → LIVING-SPEC

Trigger: `audit-distill` with first production cycle findings.

---

## Gotchas — Observed Failure Points
<!-- Populated by knowledge-compound after cycles where this skill underperformed -->
```

---

## 5. Skills cần sửa

### 5.1 `skill-init` — DPS scaffold

**Thêm vào sau Step 2 (Create Directory Structure):**

```markdown
## Step 2b: DPS Scaffold (Optional — recommended for non-trivial projects)

```bash
mkdir -p docs/superskills/DPS_v5/.agent docs/superskills/DPS_v5/.dps

# Create blank DPS canonical files (DRAFT status):
# Copy DPS v5 templates from framework
cp ~/.claude/skills/dps-templates/README.md    docs/superskills/DPS_v5/README.md
cp ~/.claude/skills/dps-templates/CONTRACTS.md docs/superskills/DPS_v5/CONTRACTS.md
cp ~/.claude/skills/dps-templates/BLUEPRINT.md docs/superskills/DPS_v5/BLUEPRINT.md
cp ~/.claude/skills/dps-templates/ADR.md       docs/superskills/DPS_v5/ADR.md
cp ~/.claude/skills/dps-tools/dps.py           docs/superskills/DPS_v5/tools/dps.py

echo "DPS scaffold created. Run dps-init after brainstorming to populate."
```

**Note:** DPS scaffold là optional. Simple scripts/utilities không cần full DPS ceremony.
Indicators cần DPS: multi-component, external integrations, team > 1 người, production SaaS.
```

**Thêm vào `project-constitution.md` template:**
```markdown
## DPS Profile
<!-- DPS-Lite | DPS-Standard | DPS-Critical -->
Profile: {{PROFILE}}
DPS Location: docs/superskills/DPS_v5/
DPS Tooling: docs/superskills/DPS_v5/tools/dps.py
```

---

### 5.2 `brainstorming` — SYSTEM INTENT alignment

**Thêm vào Spec self-review (Step 7):**

```markdown
## Step 7b: DPS SYSTEM INTENT self-check

If project has DPS initialized OR spec will be promoted to DPS:
Verify spec có answers cho tất cả SYSTEM INTENT fields:

```
[ ] PROBLEM: stated from user perspective (not technical solution)
[ ] FOR: specific user segment (not "everyone" / "users")
[ ] ASSUMING: ≥ 2 explicit world assumptions written down
[ ] WILL_DRIFT_IF: ≥ 1 trigger for assumption failure (business context, not technical)
[ ] NON-GOALS: ≥ 1 explicit out-of-scope item
[ ] ANTI-REQUIREMENTS: at least considered (may be "none identified")
```

If any missing → fix in spec before setting SPEC_APPROVED: true.
These fields prevent scope creep and assumption drift throughout implementation.
```

**Thêm vào "After User Approves Design" section:**

```markdown
**Optional: Promote to DPS structure**
For non-trivial projects, run `dps-init` after this commit.
`dps-init` extracts SYSTEM INTENT, schemas, and components from this spec
into structured DPS canonical files.
```

---

### 5.3 `audit-design` — Arc 1 integration ← Thay đổi lớn nhất

**Thêm DPS Detection block vào Pre-Check:**

```markdown
## DPS Detection

```bash
# Check if DPS is present and status:
DPS_STATUS=$(grep "DPS STATUS:" docs/superskills/DPS_v5/BLUEPRINT.md 2>/dev/null | head -1 | awk '{print $NF}')
echo "DPS STATUS: ${DPS_STATUS:-NOT_PRESENT}"
```

IF DPS_STATUS = DRAFT or PROOF-READY:
  → Run **DPS-Aware Audit** (Section below) IN ADDITION TO standard VHEATM FAST
IF DPS_STATUS = NOT_PRESENT:
  → Run standard VHEATM FAST only (unchanged behavior)
IF DPS_STATUS = APPROVED-SSOT or higher:
  → Idempotency check applies (re-audit only on escalation)
```

**Thêm DPS-Aware Audit block sau Step 2 (Pre-mortem):**

```markdown
## DPS-Aware Arc 1 Checks (runs if DPS present)

These checks verify DPS structural correctness — complementary to VHEATM FAST.
Mechanical checks (fast, < 2 min):

```bash
# 1. Single-definition rule: no schema defined in multiple places
grep -rn "^### " docs/superskills/DPS_v5/CONTRACTS.md | awk -F: '{print $NF}' | sort | uniq -d

# 2. Broken Ref<X>: every Ref<X> in BLUEPRINT resolves to CONTRACTS
grep -o "Ref<[^>]*>" docs/superskills/DPS_v5/BLUEPRINT.md | sort | uniq | while read ref; do
  schema=$(echo "$ref" | sed 's/Ref<\(.*\)>/\1/')
  grep -q "$schema" docs/superskills/DPS_v5/CONTRACTS.md || echo "BROKEN: $ref"
done

# 3. Version sync: all 4 files have matching status/profile
grep "DPS STATUS:" docs/superskills/DPS_v5/{README,CONTRACTS,BLUEPRINT,ADR}.md 2>/dev/null

# 4. Run DPS linter if available:
python3 docs/superskills/DPS_v5/tools/dps.py lint --strict 2>/dev/null || echo "dps.py not available — skip"
```

Record DPS structural findings in Risk Assessment output:
```
### DPS Arc 1 Checks
Single definition: PASS | VIOLATIONS: [list]
Broken Ref<X>:    PASS | BROKEN: [list]
Version sync:     PASS | DRIFT: [list]
DPS lint:         PASS | FINDINGS: [list]
```

**Gate integration:**
- Any DPS structural VIOLATION → auto-escalate Gate Result to HOLD
- DPS lint findings → treat as L3 (Data) finding in VHEATM scan
```

**Thêm vào Gate routing:**

```markdown
**After Gate Result:**
- PASS / PASS WITH FLAGS: invoke `dps-promote` (DRAFT → PROOF-READY), then `writing-plans`
- HOLD: return to `brainstorming` OR fix DPS structural issues, then re-run audit-design
```

---

### 5.4 `writing-plans` — DPS Section 8 integration

**Thêm DPS Detection vào Pre-Check:**

```markdown
## DPS Section 8 Check

```bash
# Check if DPS has build order:
grep -c "PHASE 0" docs/superskills/DPS_v5/BLUEPRINT.md 2>/dev/null | xargs echo "DPS phases defined:"
```

If DPS APPROVED-SSOT AND Section 8 has phases filled:
  → Import phase/task structure from BLUEPRINT Section 8
  → Plan document: add header `> Build order imported from DPS BLUEPRINT §8`
  → Do NOT create new build order — work within DPS phases

If DPS APPROVED-SSOT AND Section 8 is empty/template:
  → Generate plan as normal
  → Write phase/task structure BACK to BLUEPRINT Section 8
  → Commit: `git commit -m "dps: populate BLUEPRINT §8 build order [writing-plans]"`

If DPS NOT PRESENT:
  → Standard behavior (unchanged)
```

---

### 5.5 `adr-commit` — Rich ADR format

**Upgrade Step 3.5 ADR format để tương thích DPS ADR.md:**

```markdown
## Step 3.5: ADR Gate ← MANDATORY (DPS-enhanced format)

Choose output target:
```bash
# DPS present? → append to docs/superskills/DPS_v5/ADR.md
# DPS absent?  → standalone file (legacy format, unchanged)
ls docs/superskills/DPS_v5/ADR.md 2>/dev/null && echo "DPS mode" || echo "Standalone mode"
```

**DPS ADR format (khi DPS present):**

```markdown
---
## ADR-{{N}}: {{Feature Name}}

<!-- dps:id=ADR-{{N}} -->
<!-- dps:type=adr -->

**DATE:** {{YYYY-MM-DD}}
**STATUS:** ACCEPTED
**CHANGE CLASSIFICATION:** {{DESIGN CHANGE | SPEC BUG | IMPLEMENTATION BUG | INTENT DRIFT | EXTERNAL CONSTRAINT CHANGE}}

### Context
{{What problem forced this decision?}}

### Decision
{{What was built or changed? One concrete paragraph.}}

### Alternatives Considered
{{At least one alternative and why rejected.}}

### Consequences
{{What improved? What worsened? What debt was created?}}

### CONFIDENCE: {{HIGH | MEDIUM | LOW}}
### VOLATILITY: {{STABLE | WATCHFUL | VOLATILE}}
### VALIDATION TARGET: {{Required if CONFIDENCE = LOW}}
### WATCH SIGNAL: {{Required if VOLATILITY = WATCHFUL or VOLATILE}}
### LAST CONFIRMED: {{YYYY-MM-DD}} (INITIAL)

### IMPACT RADIUS
Components: {{list component names from DPS Component Registry}}
Schemas: {{list schema names from DPS CONTRACTS.md}}
Cascade Review: {{✅ Not needed | 🔄 Pending: component/schema list}}

### Evidence (T1/T2)
{{Ran command → output | CI passed | peer confirmed}}

### Part 10: Cycle Retrospective
{{For knowledge-compound: what surprised us, what to do differently}}
---
```

**DPS sync after ADR write:**
```bash
cd docs/superskills/DPS_v5/
python3 tools/dps.py sync
python3 tools/dps.py check
git add docs/superskills/DPS_v5/
git commit -m "dps: sync sidecars after ADR-{{N}} [adr-commit]"
```

**Auto-promote if DPS APPROVED-SSOT:**
If implementation just started (first adr-commit on this branch):
  → run `dps-promote`: APPROVED-SSOT → IMPLEMENTATION-ACTIVE
```

**Thêm G.CDOC check DPS-aware:**

```markdown
## Step 3.6: G.CDOC — DPS Alignment Check (enhanced)

Standard G.CDOC: re-read ADR Section 3 claims against actual code.

**DPS extension:** Also check:
```bash
# Component names in ADR IMPACT RADIUS still exist in code?
# Schema names still match implementation?
# Any Ref<X> broken after this implementation?
python3 docs/superskills/DPS_v5/tools/dps.py check 2>/dev/null
```
```

---

### 5.6 `knowledge-compound` — Arc 2 feed

**Thêm Category 5: DPS Living Spec Update**

```markdown
### Category 5: DPS Living Spec (Arc 2 feed) ← New

*Run if DPS present and STATUS ≥ IMPLEMENTATION-ACTIVE*

```bash
DPS_STATUS=$(grep "DPS STATUS:" docs/superskills/DPS_v5/README.md 2>/dev/null | awk '{print $NF}')
[ "$DPS_STATUS" = "IMPLEMENTATION-ACTIVE" ] || [ "$DPS_STATUS" = "LIVING-SPEC" ] && echo "Arc 2 update needed"
```

**5a. Learning Loop response (BLUEPRINT §8):**
Read ADR Part 10 (Cycle Retrospective). For each surprise or new insight:
- Does it change an assumption in SYSTEM INTENT? → Update WILL_DRIFT_IF or ASSUMING
- Does it invalidate an ADR? → Update CONFIDENCE tag; if major → create new ADR
- Does it reveal spec gap? → Add SPEC NOTE in BLUEPRINT §5 for affected component

**5b. Update LAST CONFIRMED on relevant ADRs:**
ADRs whose IMPACT RADIUS overlaps with this cycle's changed components:
```bash
# Which ADRs cover components touched this cycle?
git diff --name-only HEAD~1 | xargs grep -l "dps:id=ADR" 2>/dev/null
```
For each relevant ADR: update `LAST CONFIRMED: {{today's date}}`

**5c. Promote to LIVING-SPEC if criteria met:**
Criteria: ≥ 1 Learning Loop response written + Scope Boundary Log updated + metrics confirmed
→ invoke `dps-promote`: IMPLEMENTATION-ACTIVE → LIVING-SPEC

**Record in compound-wiki entry:**
```markdown
### DPS Arc 2 Updates
- LAST CONFIRMED updated: [ADR-N, ADR-M]
- Learning Loop: [what changed in BLUEPRINT §8]
- Spec promoted to: [LIVING-SPEC | still IMPLEMENTATION-ACTIVE]
```
```

---

### 5.7 `audit-distill` — DPS Smell mapping

**Thêm vào Step 2 (Map Findings to Target Skills):**

```markdown
### DPS Smell Mapping (khi DPS present)

Sau khi map findings vào Super Skills targets, cũng map sang DPS Smell Indicators:

| Finding type | DPS Smell category | DPS Action |
|---|---|---|
| Spec/design assumption wrong | Arc 2 / CONFIDENCE = LOW | Downgrade Confidence → WATCHFUL/VOLATILE |
| Schema at 2 places in code | Arc 1 / Single-definition violation | Update CONTRACTS.md; add Ref<X> in BLUEPRINT |
| Agent kept asking about behavior | Arc 1 / Pseudocode underdetermined | Improve BLUEPRINT §5 component spec |
| Component renamed but DPS not updated | Arc 2 / implementation drift | Run dps.py sync; update component name |
| External API behavior changed | Arc 2 Trigger 1 | Update External Contract; update ADR Confidence |
| Bug from assumption about dependency | Arc 1 / Dependency Fitness | Add/update Dependency Fitness Registry entry |

```bash
# Check DPS for matching Smell Indicators:
python3 docs/superskills/DPS_v5/tools/dps.py lint --strict 2>/dev/null
```

If DPS is LIVING-SPEC → update relevant sections directly.
If DPS is IMPLEMENTATION-ACTIVE → add SPEC NOTE; schedule update at next phase gate.
```

---

### 5.8 `using-super-skills` — Registry update

**Thêm vào Design & Planning section:**

```markdown
| `dps-init`    | After brainstorming SPEC_APPROVED; when spec has SYSTEM INTENT, schemas, components |
| `dps-promote` | After audit-design PASS; after user sign-off; after first production cycle |
```

**Thêm vào Cognitive Load Circuit Breaker:**

```markdown
# DPS-specific signal: spec conflict
IF implementation repeatedly fails because "spec isn't clear":
  → Stop. This is a DPS SPEC BUG, not a code bug.
  → Classify per Change Classification Protocol
  → Fix BLUEPRINT.md / CONTRACTS.md first
  → Then re-implement
```

**Thêm vào Red Flags:**

```markdown
| "The spec is clear enough" | DPS pseudocode is evidence-checkable: if agent asks follow-up questions, pseudocode is not clear enough |
| "ADR doesn't need CONFIDENCE rating" | CONFIDENCE = LOW without VALIDATION TARGET = guaranteed ignored debt |
```

---

## 6. Workflow tích hợp đầy đủ

### Dự án mới (full DPS)

```
1. skill-init          → tạo docs/superskills/ + docs/superskills/DPS_v5/ scaffold
2. domain-alignment    → populate CONTEXT.md vocabulary
3. brainstorming       → approved spec với SYSTEM INTENT fields đầy đủ
4. dps-init            → elevate spec → DPS DRAFT canonical files
5. audit-design        → VHEATM FAST + Arc 1 checks → PASS → dps-promote (DRAFT→PROOF-READY)
6. [User review]       → dps-promote (PROOF-READY→APPROVED-SSOT)
7. writing-plans       → plan imports/populates DPS §8
8. task-risk-score     → feeds Component Registry risk profile
9. using-git-worktrees → feature branch
10. tdd-verified       → tests first
11. [implement]
12. verification-before-completion → T1/T2 evidence
13. specialist-review  → STRIDE/OWASP/ATAM routing
14. adr-commit         → DPS ADR format + dps.py sync → dps-promote (APPROVED-SSOT→IMPLEMENTATION-ACTIVE)
15. knowledge-compound → compound-wiki + DPS Learning Loop (Arc 2)
16. [ship to production]
17. audit-distill      → VHEATM audit findings → Gotchas + DPS Smell update
18. knowledge-compound → dps-promote (IMPLEMENTATION-ACTIVE→LIVING-SPEC)
```

### Dự án hiện tại (migration từ v4.6)

```
# Week 1: No disruption
→ Tiếp tục dùng Super Skills v4.6 như cũ

# Week 2: Upgrade ADR format
→ Các ADR mới dùng DPS format (thêm CONFIDENCE, VOLATILITY, IMPACT RADIUS)
→ Không cần upgrade ADRs cũ

# Week 3: Opt-in DPS for next feature
→ Chạy dps-init sau brainstorming cho feature tiếp theo
→ Upgrade audit-design với DPS checks
→ Upgrade adr-commit với DPS sync

# Month 2: Full pipeline
→ Tất cả new features đi qua đầy đủ pipeline
→ Legacy specs vẫn hoạt động (backward compat)
```

---

## 7. Changelog đề xuất cho super-skills v5

### New skills (2)
- `dps-init` — Elevate approved spec to DPS canonical structure
- `dps-promote` — Lifecycle gate management (DRAFT → ... → LIVING-SPEC)

### Modified skills (8)
- `skill-init` — Add DPS scaffold creation (Step 2b)
- `brainstorming` — SYSTEM INTENT self-check (Step 7b) + dps-init suggestion
- `audit-design` — DPS detection + Arc 1 structural checks + dps-promote trigger
- `writing-plans` — DPS §8 import/export
- `adr-commit` — DPS ADR format + dps.py sync + auto-promote to IMPLEMENTATION-ACTIVE
- `knowledge-compound` — Category 5 (DPS Living Spec / Arc 2 feed)
- `audit-distill` — DPS Smell mapping table
- `using-super-skills` — Registry update + Red Flags + Circuit Breaker DPS signal

### New shared files (2)
- `shared/dps-integration-guide.md` — Quick reference cho DPS integration points
- `shared/change-classification-protocol.md` — Extracted từ DPS README để standalone usable

### New bootstrap templates (4)
- `bootstrap-templates/dps-README.template.md`
- `bootstrap-templates/dps-CONTRACTS.template.md`
- `bootstrap-templates/dps-BLUEPRINT.template.md`
- `bootstrap-templates/dps-ADR.template.md`

### New tools
- `tools/dps.py` — copied from DPS v5 (tools/dps.py), usable standalone

### Nano files (update)
All modified skills cần update nano file tương ứng.

---

## 8. Những thứ KHÔNG cần tích hợp

Một số tính năng DPS v5 không phù hợp hoặc không cần thiết trong Super Skills context:

| DPS Feature | Lý do không integrate |
|---|---|
| `dps.py lint --project-mode` (fail on placeholder) | Super Skills đã có verification-before-completion để catch TBDs |
| `.pre-commit-config.yaml` | Nằm ngoài scope của skills framework — user tự setup |
| `.github/workflows/dps-integrity.yml` | Tương tự — CI setup là project concern, không phải skill concern |
| DPS-Lite profile selection | Dùng complexity gate sẵn có của audit-design thay vì thêm profile logic |
| Spec Compaction Rule (explicit) | knowledge-compound đã handle implicit via compound-wiki archival |
| Stable ID `<!-- dps:id= -->` markers | Useful but optional — document trong dps-init Gotchas, không enforce |

---

## 9. Rủi ro và giảm thiểu

| Rủi ro | Xác suất | Impact | Giảm thiểu |
|---|---|---|---|
| DPS quá ceremony cho small projects | CAO | MEDIUM | DPS là optional. skill-init tạo scaffold nhưng chỉ dps-init activate nó. Complexity gate trong audit-design vẫn hoạt động cho small specs |
| dps.py unavailable ở một số môi trường | MEDIUM | LOW | Mọi DPS check đều có bash fallback. dps.py là enhancement, không phải hard dep |
| ADR format break với existing ADR files | CAO | LOW | DPS format chỉ dùng cho ADR mới. Legacy ADRs vẫn valid. knowledge-compound đọc được cả hai format |
| Writing-plans conflict với BLUEPRINT §8 | MEDIUM | MEDIUM | Explicit priority rule: DPS APPROVED-SSOT → §8 là authority. knowledge-compound sync sau mỗi cycle |
| Overhead làm chậm agent execution | MEDIUM | MEDIUM | Budget mode trong using-super-skills extend để skip DPS checks khi token budget thấp |

---

## 10. Thứ tự implementation

Đây là sequence được recommend để implement các thay đổi theo từng bước:

**Phase 1 — Foundation (1-2 ngày):**
1. `shared/change-classification-protocol.md` (standalone extract từ DPS README)
2. Nâng cấp ADR format trong `adr-commit` (backward compat, additive only)
3. Bootstrap templates (4 DPS templates)

**Phase 2 — New Skills (2-3 ngày):**
4. `dps-init` SKILL.md + nano
5. `dps-promote` SKILL.md + nano
6. Cập nhật `using-super-skills` registry

**Phase 3 — Integration hooks (3-4 ngày):**
7. `audit-design` DPS detection + Arc 1 checks
8. `writing-plans` §8 integration
9. `knowledge-compound` Category 5
10. `audit-distill` DPS Smell mapping

**Phase 4 — Polish (1-2 ngày):**
11. `skill-init` Step 2b
12. `brainstorming` Step 7b
13. All nano files update
14. README v5 update

**Total estimate:** ~10 ngày để viết đầy đủ + test. Có thể ship phase 1+2 trước (backward compat), phase 3+4 sau.

---

## Appendix: DPS v5 key concepts cheat sheet

```
SYSTEM INTENT         → Why does this system exist? (not what it does)
CONTRACTS.md          → Single source of schemas — define once, Ref<X> everywhere else
BLUEPRINT.md          → How the system behaves — pseudocode until agent can implement without questions
ADR.md                → Why decisions were made — CONFIDENCE + VOLATILITY + IMPACT RADIUS per ADR
DPS STATUS            → DRAFT → PROOF-READY → APPROVED-SSOT → IMPLEMENTATION-ACTIVE → LIVING-SPEC
Arc 1                 → Proof at t=0: is this design correct? (audit-design implements this)
Arc 2                 → Living proof t>0: is this design STILL correct? (knowledge-compound + audit-distill)
CONFIDENCE            → How sure are we this ADR assumption is correct? LOW needs VALIDATION TARGET
VOLATILITY            → How likely is this assumption to change? VOLATILE needs WATCH SIGNAL
IMPACT RADIUS         → What components/schemas does this ADR affect? (cascade review scope)
Change Classification → IMPLEMENTATION BUG / SPEC BUG / DESIGN CHANGE / INTENT DRIFT / EXTERNAL CONSTRAINT CHANGE
Spec-is-Primary Rule  → DPS wins when code conflicts. Fix code OR update spec first — never both simultaneously
Proof Handoff         → What must be stress-tested before APPROVED-SSOT? (surfaces, not methods)
```
