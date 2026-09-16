# Fixture Inventory Template

Fillable catalog of every fixture in a suite — type, strategy, cost, sharing, and
contamination risk — plus the hot-spot, shared-mutable-audit, and factory-health passes that
turn the inventory into a prioritized cleanup list.

> For the strategy names (transient fresh, persistent fresh, shared immutable, shared mutable, lazy), see [fixture-management.md](../references/fixture-management.md).
> For building a factory/object-mother layer from scratch, see [fixture-framework-design.md](../references/fixture-framework-design.md).

## How to use this

List every fixture used by more than one test first — those carry the contamination risk.
Single-use inline fixtures don't need a row unless they're expensive.

## Header

| Field | Value |
|---|---|
| Repo / module | |
| Date | |
| Owner | |

## Fixture Catalog

| Fixture Name | Type | Strategy | Scope | Setup Cost (ms) | Used By (N tests) | Mutates Shared State? | Teardown Owner | Contamination Risk |
|---|---|---|---|---|---|---|---|---|
| | | | | | | | | |
| | | | | | | | | |
| | | | | | | | | |
| | | | | | | | | |
| *`current_user_factory`* | *factory* | *transient fresh* | *per-test* | *12* | *340* | *no* | *n/a (in-memory)* | *low* |
| *`seeded_catalog`* | *seed* | *shared immutable* | *per-suite* | *820* | *58* | *yes — one test toggles a feature flag on it* | *suite teardown hook* | *high* |

Type values: `factory`, `seed`, `file`, `shared object`.
Strategy values: `transient fresh`, `persistent fresh`, `shared immutable`, `shared mutable`, `lazy`.
Scope values: `per-test`, `per-file`/`per-module`, `per-suite`, `per-worker` (parallel runners).

A fixture marked "shared immutable" but with any row in the catalog also marked "mutates
shared state? yes" is a contradiction — it means the immutability contract has already been
broken by at least one test and the strategy label is currently a lie, not a description.

## Hot-Spot Table

Fixtures consuming the most aggregate suite time (setup cost × N tests). Sort descending.

| Fixture Name | Aggregate Cost (setup × N) | Remediation |
|---|---|---|
| | | |
| | | |
| *`seeded_catalog`* | *820ms × 58 = 47.6s* | *Convert to lazy: build once per worker, not per suite run* |

Rank by aggregate cost, not per-call cost — a fixture costing 2ms but used by 50,000 tests can
dominate suite runtime more than one costing 800ms used by 60. Common remediations: fresh →
lazy-shared-immutable, persistent-DB fixture → in-memory fake, per-test rebuild → per-worker
build with a cheap per-test reset.

## Shared-Mutable Audit

Every fixture marked "mutates shared state? yes" in the catalog gets a row here — justify it
or plan its removal. Per SKILL.md, shared mutable fixtures are almost never acceptable.

| Fixture Name | Why It's Shared | Justification (or) | Migration Plan |
|---|---|---|---|
| | | | |
| | | | |
| *`seeded_catalog`* | *Expensive to rebuild per test* | *— none accepted* | *Move flag-toggle test to its own fresh seed; freeze `seeded_catalog` as read-only* |

Acceptable justifications are rare and narrow: read-only reference/lookup data that no
production code path or test ever writes to, guarded by a lint or runtime assertion that
throws on mutation. "It's expensive to rebuild" is a performance argument, not a correctness
justification — it belongs in the Hot-Spot table's remediation column instead.

## Contamination Checklist

Run this against the suite as a whole, not per fixture. Check each source that the suite
actually isolates correctly; leave unchecked what's still a risk.

- [ ] Global state (module attributes, class-level state, singletons)
- [ ] Caches (in-process or shared, e.g. ETS tables, memoization)
- [ ] Filesystem (temp dirs cleaned up, no fixed paths reused across tests)
- [ ] Environment variables (restored after tests that mutate them)
- [ ] Ports (dynamically allocated, not hardcoded)
- [ ] Clock (injected, not wall-clock `now()` inside the SUT)
- [ ] Database rows outside the test's own transaction/sandbox
- [ ] Background jobs / queues (drained or disabled between tests)

## Factory-Layer Health

| Question | Answer |
|---|---|
| Does a factory-lint test exist (asserts every factory builds valid output)? | [ ] yes  [ ] no |
| Are all traits exercised by at least one test? | [ ] yes  [ ] no — untested traits: |
| Sequence collision risk under parallel test runs? | [ ] none  [ ] possible — describe: |
| Are factories colocated with the schema/type they build, or drifting? | |

## Measuring Setup Cost

Setup cost is wall-clock time from fixture invocation to the SUT being ready to receive the
test's action, measured under the suite's normal parallelism — not measured in isolation,
which hides contention (DB connection pool exhaustion, shared temp-dir locks) that only shows
up under load.

| Question | Answer |
|---|---|
| Measured under normal CI parallelism? | [ ] yes  [ ] no |
| Measurement method (profiler, timestamps, tool built-in) | |
| Date measured | |

## Common Mistakes When Filling This Out

| Mistake | Why It's Wrong | Fix |
|---|---|---|
| Labeling a fixture "shared immutable" from intent rather than enforcement | Nothing stops the next test from mutating it; the label becomes aspirational | Add a runtime guard (freeze, read-only wrapper) or a lint rule, then label it |
| Only cataloging fixtures with dedicated setup functions | Inline per-test setup that's copy-pasted across dozens of tests is still a fixture — and a maintenance liability | Catalog any setup pattern duplicated 3+ times, even inline ones |
| Computing "used by N tests" from a single test file | Undercounts shared fixtures reused across modules, skewing the Hot-Spot ranking | Grep/search the whole suite, not just the fixture's own test file |

## Action Items

| Item | Rationale | Owner | Status |
|---|---|---|---|
| | | | [ ] open [ ] done |
| | | | [ ] open [ ] done |
| *Freeze `seeded_catalog` as read-only, move mutation to its own fixture* | *Removes suite's only shared-mutable fixture* | *jdoe* | *[ ] open* |

Prioritize by risk × frequency: a shared-mutable fixture used by hundreds of tests outranks a
slow-but-isolated fixture used by three, even though the slow one shows up higher in the
Hot-Spot table.
