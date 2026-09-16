# Test Suite Audit Worksheet

A fillable intake for auditing an existing test suite. Copy this file per audit, fill every
section with real numbers, and file it alongside the findings ticket. Blank cells are the point —
an auditor who cannot fill a cell has found a gap in observability, not just in the suite.

## How to use this

1. Work top to bottom: Identity → Inventory → Runtime → Adequacy → Reliability → Structure.
2. Every number needs a source (command, dashboard, or file:line) — write it in, don't eyeball it.
3. Finish with the Findings table and Prioritized Action List before closing the audit.
4. Re-run Adequacy + Reliability after any rehab pass and diff against this baseline.

> For the full audit workflow, see [../references/test-strategy-and-architecture.md](../references/test-strategy-and-architecture.md).
> For naming what's wrong once you find it, see [../references/test-smells-and-refactorings.md](../references/test-smells-and-refactorings.md).

---

## 1. Suite Identity

| Field | Value |
|---|---|
| Repo | |
| Module / scope audited | |
| Stack(s) | ☐ Elixir  ☐ JS/TS  ☐ Python  ☐ C/C++  ☐ Other: |
| Date | |
| Auditor | |
| Commit / tag audited | |

## 2. Inventory

| Layer | Test count | Assertion count | Notes |
|---|---|---|---|
| Unit | | | |
| Integration | | | |
| Contract | | | |
| E2E | | | |
| **Total** | | | |

| Metric | Value |
|---|---|
| Test LOC | |
| Production LOC | |
| Test-to-production LOC ratio | |

## 3. Runtime

| Metric | Value |
|---|---|
| Total wall time (full suite, cold) | |
| Total wall time (full suite, warm/cached) | |

| Layer | Wall time | % of total |
|---|---|---|
| Unit | | |
| Integration | | |
| Contract | | |
| E2E | | |

### Slowest 10 tests

| # | Test | File:line | Duration | Layer |
|---|---|---|---|---|
| 1 | | | | |
| 2 | | | | |
| 3 | | | | |
| 4 | | | | |
| 5 | | | | |
| 6 | | | | |
| 7 | | | | |
| 8 | | | | |
| 9 | | | | |
| 10 | | | | |

| Metric | Value |
|---|---|
| Est. time in fixture setup/teardown | |
| Est. time in assertions/execution | |

## 4. Adequacy

| Metric | Value | Module measured |
|---|---|---|
| Line coverage % | | |
| Branch coverage % | | |
| Mutation score % | | |
| Assertion-free test count | | |
| Tests per public function (median) | | |

> For what each of these actually proves, see [../references/coverage-and-adequacy.md](../references/coverage-and-adequacy.md).
> For running the mutation score, see [../references/defect-seeding-and-mutation-testing.md](../references/defect-seeding-and-mutation-testing.md).

## 5. Reliability

| Metric | Value |
|---|---|
| Flake rate (failures / total runs, last N=___ runs) | |
| Quarantined test count | |
| Oldest quarantined test (age) | |
| Tests requiring retry to pass in CI | |

> For classifying flakes before you fix them, see [../references/flaky-tests-and-determinism.md](../references/flaky-tests-and-determinism.md).

## 6. Structure

### Smell counts by family

| Family | Count found |
|---|---|
| Obscure Test | |
| Conditional Test Logic | |
| Fragile Test | |
| Erratic Test | |
| Slow Test | |
| Assertion Problems | |

> Run the full pass with [test-smell-checklist.md](test-smell-checklist.md).

| Field | Value |
|---|---|
| Dominant fixture strategy in use | ☐ Fresh transient  ☐ Fresh persistent  ☐ Shared immutable  ☐ Shared mutable  ☐ Lazy |
| Test-double usage — Dummy | count: |
| Test-double usage — Stub | count: |
| Test-double usage — Spy | count: |
| Test-double usage — Mock | count: |
| Test-double usage — Fake | count: |

## 7. Risk Map

| Module | Current coverage | Current mutation score | Business/blast risk | Gap |
|---|---|---|---|---|
| *auth/session.ex* | *91%* | *38%* | *high — auth bypass* | *coverage high, mutation low: assertions weak* |
| | | | | |
| | | | | |

## 8. Findings

| Finding | Severity | Evidence (file:line) | Recommended action | Effort |
|---|---|---|---|---|
| | ☐ Crit ☐ High ☐ Med ☐ Low | | | ☐ S ☐ M ☐ L |
| | ☐ Crit ☐ High ☐ Med ☐ Low | | | ☐ S ☐ M ☐ L |
| | ☐ Crit ☐ High ☐ Med ☐ Low | | | ☐ S ☐ M ☐ L |

## 9. Prioritized Action List (risk × cheapness)

| Rank | Action | Why now | Owner |
|---|---|---|---|
| 1 | | | |
| 2 | | | |
| 3 | | | |

## 10. Sign-off

| Field | Value |
|---|---|
| Baseline recorded (date) | |
| Baseline mutation score to beat | |
| Next re-measure date | |
| Signed off by | |

---

## Appendix: Commands to gather this data

Verify exact flags against the installed tool version before running in CI.

**Elixir**
```
mix test --cover                                  # line coverage
grep -rLE 'assert|refute|assert_' test/ --include='*_test.exs'   # assertion-free tests (verify)
mix test --slowest 10                             # slowest tests
mix test --cover && mix test.coverage             # coverage report (excoveralls setup-dependent)
```

**JS/TS**
```
jest --listTests | wc -l                          # test file count
jest --coverage                                   # line/branch coverage
jest --coverage --json | jq '.testResults[] | select(.numFailingTests==0 and .numPassingTests==0)'  # verify manually
jest --verbose --json | jq -r '.testResults[].perfStats.runtime' # per-file time (verify field name vs jest version)
```

**Python**
```
pytest --collect-only -q | wc -l                  # test count
pytest --cov --cov-report=term-missing            # line coverage
grep -rL 'assert' tests/ --include='test_*.py'    # assertion-free tests (verify)
pytest --durations=10                             # slowest tests
```

**C/C++**
```
ceedling test:all                                 # run + report (Unity/CMock)
gcov -b *.gcda | grep -A2 "File"                  # line + branch coverage
lcov --capture --directory . --output-file cov.info && genhtml cov.info -o out/
```
