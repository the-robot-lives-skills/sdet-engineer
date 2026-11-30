# Flake Triage Log

Fillable running log of flaky tests: the active table you triage against, the resolution log
once a structural fix lands, a quarantine ledger with hard expiries, and a reproduction-record
template so a flake can be reproduced deterministically before anyone touches it.

> For the five root causes and their structural fixes, see [flaky-tests-and-determinism.md](../references/flaky-tests-and-determinism.md).
> For bisection and minimization once a flake is reproducible, see [test-debugging-and-triage.md](../references/test-debugging-and-triage.md).

## How to use this

A test goes in the Active table the first time it fails without a code change to explain it.
It leaves only when Fixed (moved to Resolution Log) or when quarantine expiry forces
escalation. Never delete a row — move it.

## Purpose and Flake-Budget Policy

| Field | Value |
|---|---|
| Suite target flake rate | e.g. < 0.5% of runs |
| Current flake rate | |
| Breach threshold (triggers escalation) | e.g. > 1% over a rolling 7-day window |
| Escalation owner when breached | |
| Last computed | |

## Active Flake Table

Classification must be one of: `time`, `randomness`, `concurrency`, `order`, `external I/O`,
`resource`. Status must be one of: `investigating`, `quarantined`, `fixed`.

| Test ID | First Seen | Occurrences | Observed Rate | Classification | Failure Signature | Owner | Status | Quarantine Expiry |
|---|---|---|---|---|---|---|---|---|
| | | | | | | | | |
| | | | | | | | | |
| | | | | | | | | |
| *`InvoiceTest#test_month_end_rollup`* | *2026-02-11* | *6* | *~4%* | *time* | *`assert_in_delta` off by one day near month boundary* | *jdoe* | *quarantined* | *2026-03-15* |

Observed rate = occurrences / total runs since first seen, not occurrences / occurrences-plus-
one-pass — undercounting the denominator makes a rare flake look common and misdirects triage
priority.

## Resolution Log

Filled in once a fix lands and is verified — this is the evidence trail, not just a changelog
entry.

| Test ID | Root Cause | Structural Fix Applied | Verified How | Date Closed |
|---|---|---|---|---|
| | | | | |
| | | | | |
| *`InvoiceTest#test_month_end_rollup`* | *Test computed "today" at load time via `Date.utc_today`, SUT computed it at call time* | *Injected a `Clock` behaviour; test pins the clock to a fixed date* | *Ran 500× locally at parallelism 8 with clock forced to Jan 31 and Feb 1 — 0 failures* | *2026-03-04* |

"Verified how" must describe a repeated-run experiment against the specific failure condition
— not "tests pass now." A test that failed 1-in-25 needs at least a few hundred repetitions
under the reproduced condition before closure is credible.

## Quarantine Ledger

Every quarantined test has a hard expiry. When expiry passes without resolution, escalate —
do not silently extend.

| Test ID | Quarantined Date | Expiry Date | Escalation Rule on Expiry | Escalated? |
|---|---|---|---|---|
| | | | | [ ] yes [ ] no |
| | | | | [ ] yes [ ] no |
| *`InvoiceTest#test_month_end_rollup`* | *2026-02-11* | *2026-03-15* | *Page suite owner; test is deleted if not fixed by expiry + 7 days* | *[ ] yes* |

Quarantine is a mitigation with a cost, not a resolution — a quarantined test contributes
nothing to the mutation score or defect-detection claims of the suite while it sits here.
Default expiry window: 2 weeks. Longer requires the suite owner's sign-off recorded in this row.

## Classification Decision Guide

Use this before writing a guess into the Active table's classification column — the failure
signature usually points to exactly one root cause.

| If the failure signature looks like... | Classify as |
|---|---|
| Fails near midnight, month-end, leap day, or a specific timezone/DST transition | `time` |
| Fails roughly 1-in-N with no pattern tied to date, order, or load | `randomness` |
| Fails only under parallel/multi-worker execution, passes serially | `concurrency` |
| Outcome changes when `--seed`/file order changes, passes with a fixed order | `order` |
| Fails on network timeout, DNS blip, or third-party service latency | `external I/O` |
| Fails when the CI runner is under memory/CPU/disk pressure | `resource` |

## Repeat-Offender Analysis

Patterns across resolved flakes, and the systemic fix each pattern suggests (a lint rule, a
shared test helper, a CI setting) — not just the individual test fix.

| Pattern Observed | Tests Affected | Systemic Fix Suggested | Implemented? |
|---|---|---|---|
| | | | [ ] yes [ ] no |
| | | | [ ] yes [ ] no |
| *Tests call `Date.utc_today`/`DateTime.utc_now` directly instead of an injected clock* | *3 tests across billing + reporting* | *Lint rule banning direct clock calls in `lib/`; require `Clock` behaviour* | *[ ] yes* |

Run this analysis whenever three or more resolved flakes share a root-cause shape — an
individual fix closes one row above; a systemic fix here prevents the next ten from ever
reaching the Active table.

## Reproduction Record Template

Copy this block per flake under investigation. A flake without a reproduction command is not
yet triaged, regardless of how many rows it has above.

```
Test ID:              
Seed:                 
Order position:       (e.g. run 214 of 480, or --seed value)
Runner:               (e.g. mix test, pytest -p xdist, jest --ci)
Parallelism:          (worker count)
Env deltas:           (anything different from a clean CI run — TZ, locale, CPU count)
Reproduction command: 
Reproduced locally?   [ ] yes  [ ] no
Notes:                
```
