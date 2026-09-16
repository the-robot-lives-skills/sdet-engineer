# Mutation Testing Report Template

Fillable record of one mutation run: headline metrics, survivor triage, the persistent
equivalent-mutant ledger, and the delta against the previous run. Copy this file per module
per run; keep the equivalent-mutant ledger section append-only across runs for the same module.

> For operator names and what "equivalent" means, see [defect-seeding-and-mutation-testing.md](../references/defect-seeding-and-mutation-testing.md).

## How to use this

Fill every field before treating the run as evidence. A mutation score without the run
identity below it is not reproducible and should not be cited in a PR or ticket.

## Run Identity

| Field | Value |
|---|---|
| Module / package under test | |
| Commit SHA | |
| Mutation tool + version | |
| Operator set used | |
| Date | |
| Runtime (wall clock) | |
| Test suite run against mutants | |
| *Example* | *`lib/billing/invoice.ex`, `a3f9c21`, Stryker4s 0.16.1, default operator set, 2026-03-04, 41m, `mix test test/billing/`* |

## Headline Metrics

| Metric | Count | % of generated |
|---|---|---|
| Mutants generated | | 100% |
| Killed | | |
| Survived | | |
| Timed out (treated as killed unless noted) | | |
| No-coverage (never executed) | | |
| Equivalent (confirmed, excluded from denominator) | | |
| **Mutation score** (killed / (generated − equivalent)) | | — |
| **Corrected score** (killed / (generated − equivalent − no-coverage)) | | — |

Note: no-coverage mutants are a coverage gap, not a mutation-testing failure — fix coverage
first, then re-run before trusting the corrected score.

## Survivor Triage

One row per surviving mutant. Verdict must be one of: `missing assertion`, `missing case`,
`equivalent`, `dead code`. A verdict of `equivalent` moves the row into the Equivalent-Mutant
Ledger below on confirmation — do not leave it only here, future runs will re-report it as a
survivor and waste triage time.

| Mutant ID | File:Line | Operator | Mutation | Verdict | Action | Owner |
|---|---|---|---|---|---|---|
| | | | | | | |
| | | | | | | |
| | | | | | | |
| | | | | | | |
| *M-014* | *`invoice.ex:47`* | *Relational (`>` → `>=`)* | *`amount > 0` → `amount >= 0`* | *missing assertion* | *Add test for zero-amount invoice* | *jdoe* |

### Verdict Definitions

| Verdict | Meaning | Typical next action |
|---|---|---|
| `missing assertion` | The mutated path executed but no assertion checked the affected value | Add or strengthen an assertion |
| `missing case` | No test exercises the mutated branch/condition at all | Add a new test case |
| `equivalent` | The mutant produces observably identical behavior — no test can ever kill it | Move to the ledger; do not chase further |
| `dead code` | The mutated line is unreachable in practice | Delete the code, or add a test proving it should be reachable |

## Equivalent-Mutant Ledger (persistent — do not clear between runs)

Every mutant confirmed equivalent goes here permanently, so future runs don't re-litigate it.
Re-verify only if the surrounding code changes at that line. If the tool supports mutant
suppression/exclusion lists, mirror this ledger there so the tool stops re-generating and
re-reporting these mutants entirely.

| File:Line | Operator | Why Equivalent | Date Confirmed |
|---|---|---|---|
| | | | |
| | | | |
| *`invoice.ex:52`* | *Arithmetic (`+1` → `+2`)* | *Value is discarded before use; dead store removed by compiler* | *2026-03-04* |

## Comparison to Previous Run

| Field | Value |
|---|---|
| Previous run date / commit | |
| Previous mutation score | |
| Current mutation score | |
| Score delta | |
| New survivors (mutant IDs) | |
| Newly killed (mutant IDs) | |
| Regression? (score dropped without a known cause) | [ ] yes  [ ] no |

## Action Items

| Item | Rationale | Owner | Target date | Status |
|---|---|---|---|---|
| | | | | [ ] open [ ] done |
| *Add zero-amount test case* | *Kills M-014, closes a real gap* | *jdoe* | *2026-03-11* | *[ ] open* |

## Re-Measurement Record (after fixes land)

| Field | Value |
|---|---|
| Date re-run | |
| Commit SHA | |
| Mutants targeted (survivor set only, or full run?) | |
| New mutation score | |
| All targeted survivors now killed? | [ ] yes  [ ] no — list remaining: |
| Sign-off | |

## Common Mistakes When Filling This Out

| Mistake | Why It's Wrong | Fix |
|---|---|---|
| Reporting mutation score without the run identity block | Score is meaningless without tool/version/operator-set pinned — it cannot be reproduced or compared | Fill Run Identity first, every time |
| Marking a survivor `equivalent` without a `Why Equivalent` entry in the ledger | Equivalence claims decay into "someone said so once" and get re-litigated every run | Require a one-line technical justification before excluding from the denominator |
| Treating "killed" as "well-tested" | A mutant dying on an unrelated assertion elsewhere in the same test still counts as killed by most tools | Spot-check a sample of kills for assertion relevance, not just pass/fail |
| Re-running the full suite instead of the survivor set after a fix | Wastes runtime; the goal is only to confirm the targeted survivors now die | Use the tool's targeted/incremental mode against the survivor mutant IDs |

## Notes on Interpreting This Report

- A mutation score is only comparable across runs that use the **same operator set and tool
  version** — a jump in score after upgrading the tool is a measurement artifact, not progress.
- Timed-out mutants are usually infinite loops or pathological performance from the mutation
  (e.g. an off-by-one turning a bounded loop unbounded). Treating them as killed is the common
  default; flag it here if your tool config differs.
- A high no-coverage count means the mutation run measured mostly nothing — fix coverage gaps
  before spending triage time on survivors, or the score is not trustworthy at rung 5 of the
  Adequacy Ladder.
