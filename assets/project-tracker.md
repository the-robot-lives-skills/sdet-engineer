# SDET Engineer — Project Tracker

Track a test-quality engagement from first audit through proven improvement. One tracker per
module or service. The point of the baseline columns is that improvement must be *demonstrated*,
not asserted — fill the "Before" column before touching anything.

> For what to measure and what each measurement proves, see [../references/coverage-and-adequacy.md](../references/coverage-and-adequacy.md).

## Engagement Metadata

- **Repo / module**: ___
- **Stack**: ___
- **Owner**: ___
- **Started**: ___
- **Prompting concern**: ___ *(escape to production / slow suite / upcoming refactor / general)*
- **Current phase**: Audit / Measure / Plan / Rehabilitate / Verify / Closed

## Phase Checklist

| Phase | Status | Started | Completed | Notes |
|-------|--------|---------|-----------|-------|
| Audit — inventory, smells, reliability | ☐ Not Started | — | — | |
| Measure — coverage + mutation/seeded baseline | ☐ Not Started | — | — | |
| Plan — prioritized action list agreed | ☐ Not Started | — | — | |
| Rehabilitate — refactor + author | ☐ Not Started | — | — | |
| Verify — re-measure against baseline | ☐ Not Started | — | — | |
| Closed — report delivered, tickets filed | ☐ Not Started | — | — | |

## Baseline vs Current

| Metric | Before | Current | Target | Ladder rung |
|--------|--------|---------|--------|-------------|
| Line coverage | | | | 2 |
| Branch coverage | | | | 3 |
| Mutation score (module: ___) | | | | 5 |
| Seeded-defect catch rate | | | | 6 |
| Assertion-free tests | | | 0 | — |
| Suite runtime | | | | — |
| Flake rate | | | | — |
| Quarantined tests | | | 0 | — |
| Test count | | | | — |

*Record the module the mutation score was measured on. A score without a named module is not comparable across runs.*

## Findings Register

| # | Finding | Family / class | Severity | Evidence (file:line) | Action | Effort | Owner | Status |
|---|---------|----------------|----------|----------------------|--------|--------|-------|--------|
| *1* | *Settlement tests assert only that no exception raised* | *Assertion Problems* | *S2* | *test/billing/settlement_test.exs:41* | *Add Expected Object assertion on the settlement record* | *2h* | *___* | *Open* |
| 1 | | | | | | | | ☐ Open |
| 2 | | | | | | | | ☐ Open |
| 3 | | | | | | | | ☐ Open |

## Rehabilitation Passes

One row per smell family. Re-measure the mutation baseline after each pass; a drop means the pass
removed detection power and must be reverted.

| Pass | Smell family | Instances fixed | Mutation score after | Δ vs baseline | Verdict |
|------|--------------|-----------------|----------------------|---------------|---------|
| 1 | | | | | ☐ Keep ☐ Revert |
| 2 | | | | | ☐ Keep ☐ Revert |
| 3 | | | | | ☐ Keep ☐ Revert |

## Tests Deleted

Deletion requires stated evidence, not a hunch.

| Test | Evidence for deletion | Reviewer | Date |
|------|----------------------|----------|------|
| *test/billing/util_test.exs:12* | *Kills no mutants not already killed by settlement_test; asserts library behavior* | *___* | *___* |

## Flake Ledger

> Full triage detail belongs in [flake-triage-log.md](flake-triage-log.md); this is the roll-up.

| Test | Classification | Status | Quarantine expiry | Owner |
|------|----------------|--------|-------------------|-------|
| | | ☐ Investigating ☐ Quarantined ☐ Fixed | | |

## Decisions & Trade-offs

| Date | Decision | Rationale | Revisit when |
|------|----------|-----------|--------------|
| | | | |

## Accepted Risks

Gaps knowingly left open, so they are visible rather than forgotten.

| Gap | Why accepted | Detection compensating control | Sign-off | Date |
|-----|--------------|-------------------------------|----------|------|
| | | | | |

## Escape Log

Every defect that reached production during or after the engagement. Each entry produces either a
new test or an accepted risk above.

| Date | Defect | Which test should have caught it | Layer | Why it did not exist / did not fail | Test added |
|------|--------|----------------------------------|-------|-------------------------------------|------------|
| | | | | | |
