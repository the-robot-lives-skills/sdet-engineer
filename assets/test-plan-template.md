# Test Plan Template

A fillable test strategy document for a service or feature. Copy it per project, fill every
table with real rows (delete the italicized example row once you have real content, or keep it
as a reference row at the bottom), and link it from the PRD or ticket it covers.

## How to use this

1. Fill Header → Scope → Quality Objectives before writing any tests.
2. Fill Risk Register and Layer Allocation together — they constrain each other.
3. Fixture Architecture and CI Tiering are written before code, not after.
4. Entry/Exit Criteria are the contract this document exists to make explicit — do not leave them vague.

> For layer allocation and the pyramid/trophy/honeycomb decision, see [../references/test-strategy-and-architecture.md](../references/test-strategy-and-architecture.md).
> For fixture architecture patterns, see [../references/fixture-framework-design.md](../references/fixture-framework-design.md).
> For CI tiering mechanics, see [../references/ci-test-orchestration.md](../references/ci-test-orchestration.md).

---

## Header

| Field | Value |
|---|---|
| System / service / feature | |
| Owner | |
| Date | |
| Version | |
| Related PRD / ticket | |
| Reviewers | |
| Approval status | ☐ Draft ☐ In review ☐ Approved |

## Scope

Name concrete surfaces (endpoints, screens, modules), not aspirations.

**In scope:**
- [ ]
- [ ]
- [ ]

**Explicitly out of scope:**
- [ ]
- [ ]

*Example: "Password-reset email delivery is out of scope — covered by the mail-service's own
contract tests; we verify only that we call the mail-service client with correct arguments."*

## Quality Objectives

Tie each objective to a rung of the Adequacy Ladder (0=exists … 7=field escape rate) so "done" is
measurable, not aspirational.

| Objective | How measured | Adequacy Ladder rung | Target |
|---|---|---|---|
| *No known critical-path regression ships silently* | *Mutation score on payment module* | *5* | *≥ 70%* |
| | | | |
| | | | |

## Risk Register

Rank by Impact × Likelihood ÷ Detectability — a high-impact risk that fails loudly in staging is
lower priority than a medium-impact one that fails silently in production.

| Risk | Likelihood | Impact | Detectability | Test response | Owner |
|---|---|---|---|---|---|
| *Double-charge on retry after timeout* | *Med* | *High* | *Low (silent)* | *Property test: retries are idempotent under any failure injection point* | *@name* |
| | | | | | |
| | | | | | |
| | | | | | |

## Layer Allocation

| Layer | What goes here | Target count / % | Runtime budget | Who writes it |
|---|---|---|---|---|
| *Unit* | *Pure logic, single module, no I/O* | *~70% of suite* | *< 2 min total* | *Feature author* |
| Unit | | | | |
| Integration | | | | |
| Contract | | | | |
| E2E | | | | |
| Property-based | | | | |
| Manual / exploratory | | | | |

## Technique Selection

| Surface | Chosen technique | Rationale | Reference file |
|---|---|---|---|
| *Config flag combinations (7 booleans)* | *Pairwise/OATS* | *128 combos infeasible; pairwise catches most interaction defects at ~8 cases* | *combinatorial-testing-oats.md* |
| | | | |
| | | | |
| | | | |

## Contract Inventory

Every external dependency needs an explicit seam and an explicit test approach — "we'll catch it
in E2E" is not an approach.

| External dependency | Seam type | Test approach | Owner |
|---|---|---|---|
| *Billing service (HTTP)* | *Network boundary* | *Consumer-driven contract (Pact) + stub in unit tests* | *@name* |
| | | | |
| | | | |
| | | | |

## Fixture Architecture

| Aspect | Decision |
|---|---|
| Primary strategy | ☐ Fresh transient  ☐ Fresh persistent  ☐ Shared immutable  ☐ Lazy |
| Factory layer | |
| Data determinism approach | ☐ Fixed seed  ☐ Deterministic builder defaults  ☐ Other: |
| Teardown approach | ☐ Transaction rollback  ☐ Explicit delete  ☐ Ephemeral namespace/container  ☐ Other: |

> For the full pattern set (Object Mother, Test Data Builder, etc.), see [../references/fixture-management.md](../references/fixture-management.md).

## Environments

| Tier | Runs against | Data source |
|---|---|---|
| Local / unit | | |
| CI — fast tier | | |
| CI — full tier | | |
| Staging | | |
| Production (smoke only) | | |

## CI Tiering

| Tier | Trigger | Contents | Budget | Blocking? |
|---|---|---|---|---|
| *Fast* | *Every push* | *Unit + fast integration* | *< 5 min* | *Yes* |
| | | | | ☐ Yes ☐ No |
| | | | | ☐ Yes ☐ No |
| | | | | ☐ Yes ☐ No |

## Entry / Exit Criteria

**Entry criteria (testing starts when):**
- [ ] _______________________ (measurable threshold: _______)
- [ ] _______________________ (measurable threshold: _______)

**Exit criteria (we ship when):**
- [ ] Mutation score on critical modules ≥ ____%
- [ ] Line coverage ≥ ____% (floor, not target — see coverage-and-adequacy.md)
- [ ] Flake rate over last ____ CI runs ≤ ____%
- [ ] Zero open Critical/High findings from smell checklist
- [ ] _______________________

## Non-Functional Test Plan

| Dimension | Approach | Owner | Cadence |
|---|---|---|---|
| Performance | | | ☐ Per-release ☐ Nightly ☐ Weekly |
| Security | | | ☐ Per-release ☐ Nightly ☐ Weekly |
| Accessibility | | | ☐ Per-release ☐ Nightly ☐ Weekly |
| Usability | | | ☐ Per-release ☐ Quarterly ☐ Ad hoc |

> For performance profiles, see [../references/performance-and-load-testing.md](../references/performance-and-load-testing.md).
> For abuse cases and authz matrices, see [../references/security-testing.md](../references/security-testing.md).
> For usability protocols, see [../references/ux-and-usability-testing.md](../references/ux-and-usability-testing.md).

## Known Gaps and Accepted Risks

| Gap | Why accepted | Revisit date | Signed off by |
|---|---|---|---|
| *No load test for admin bulk-export (low traffic, internal-only)* | *Blast radius small; revisit if exposed externally* | *Q1 review* | *@name* |
| | | | |
| | | | |
| | | | |

## Revision Log

| Version | Date | Change | Author |
|---|---|---|---|
| 0.1 | | Initial draft | |
| | | | |
