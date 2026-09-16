# Test Prioritization And Triage

Decision logic for a suite that has outgrown "run everything on every commit": which tests are worth
running now, which are worth keeping at all, how to allocate test investment across modules by risk,
and how to process a queue of failures and defects without drowning. Read this when the suite is
slow enough that selection is tempting, when the bug backlog has no defensible order, or when
production defects keep escaping a green pipeline.

> For the mechanics of tiering, sharding, ordering, and reporting, see [ci-test-orchestration.md](ci-test-orchestration.md).
> For diagnosing one specific failure, see [test-debugging-and-triage.md](test-debugging-and-triage.md).

---

## Part 1 — Regression Test Selection And Prioritization

### The three problems, named precisely

These get conflated constantly, and the conflation is expensive: minimization is irreversible,
selection is a per-run bet, prioritization is free of correctness risk. Rothermel and Harrold's
regression-testing framework is the canonical source for the distinction.

| Problem | Question | Output | Risk if wrong | Reversible? |
|---------|----------|--------|---------------|-------------|
| **Minimization** (suite reduction) | Which tests are permanently redundant? | A smaller suite, forever | Permanent loss of fault-detection power, discovered months later | No — requires git archaeology to undo |
| **Selection** | Which tests must run for *this* change? | A subset for one run | A fault ships because its detecting test was skipped | Yes — next full run catches it |
| **Prioritization** | In what order should all tests run? | An ordering; nothing is skipped | Slower feedback only. No fault is missed | Trivially |

Practical consequence: **adopt prioritization first, always.** It has no correctness downside and
delivers most of the developer-experience win (fail fast, cancel early). Add selection only when the
full suite exceeds the feedback budget and you can afford a full run on merge. Treat minimization as
a rare, evidence-gated act — see the governance table below.

### Selection techniques

| Technique | How the map is built | Granularity | Strengths | Where it breaks |
|-----------|---------------------|-------------|-----------|-----------------|
| **Coverage-based test-to-code map** | Instrumented run records, per test, the set of files/functions/lines executed | File → test, or function → test | Empirical; catches non-obvious couplings; directly derived from the code that ran | Map goes stale on every merge; per-line maps are large and expensive to maintain |
| **Dependency-graph reachability** | Static import/call graph; a change to module M selects tests reachable from M | Module | Cheap, no instrumentation, no coverage run | Blind to runtime binding; over-selects on hub modules that everything imports |
| **Diff-based heuristics** | Path patterns: `src/billing/**` → `test/billing/**`; changed test files always run | Directory | Zero infrastructure, understandable, reviewable in a PR | Only as good as the naming convention; silently wrong when structure drifts |
| **Hybrid (recommended)** | Function-level coverage map, unioned with dependency reachability, unioned with a hand-maintained always-run set | Function | Each layer covers another's blind spot | Requires all three to be maintained |

Function-level granularity is the sweet spot. File-level over-selects (any change to a 900-line
module selects everything touching it); line-level maps are 10–100× larger and invalidate on
formatting changes.

Build the map from a periodic full instrumented run, not continuously — a nightly job that runs the
whole suite under coverage and writes `test_id → {function ids}` into an artifact the selector reads.

```python
# selector.py — hybrid selection, function-level map + always-run set
def select(changed_functions, changed_paths, coverage_map, always_run, dep_graph):
    selected = set(always_run)                       # unconditional safety net
    for test_id, covered in coverage_map.items():    # empirical coupling
        if covered & changed_functions:
            selected.add(test_id)
    for path in changed_paths:                       # static reachability
        selected |= dep_graph.tests_reachable_from(path)
    if not coverage_map or map_is_stale():           # fail open, never fail closed
        return ALL_TESTS
    return selected
```

The last two lines are the most important in the file. **A selector must fail open.** A missing,
corrupt, or stale map means run everything — a slow pipeline is an inconvenience, a silently
under-selected pipeline is a false green.

### Safety, and why real selection is unsafe

A selection technique is **safe** if, under a given set of assumptions, it never omits a test that
would have detected a fault revealed by the full suite. Safety is a property relative to those
assumptions, and production systems violate them constantly.

| Escape hatch | Why the map misses it | Mitigation |
|--------------|----------------------|------------|
| **Reflection / dynamic dispatch** | `Module.concat/1`, `getattr`, DI containers, `apply/3`: the call edge does not exist statically and may not appear in the coverage run's path | Put every module reached via a dynamic registry in the always-run set; ban reflection at test-relevant seams |
| **Configuration and feature flags** | Changing a YAML/env default changes behavior with no code diff at all | Treat config files as code in the diff map; flag-flip changes trigger a full run |
| **Data-driven behavior** | Rules in a DB table, a pricing matrix, a seeded lookup | Migrations and seed files → full run of the owning domain's suite |
| **Build-time codegen** | Protobuf, GraphQL schema, Ecto/Phoenix compile-time macros, generated clients | Any change under the generator's input dir invalidates the whole map |
| **Cross-service effects** | Change in service A breaks service B's consumer contract; B's tests are not in A's map | Contract tests in the always-run set — see [contract-and-integration-testing.md](contract-and-integration-testing.md) |
| **Non-code inputs** | Dockerfile, lockfile, CI config, migration ordering | Any change outside `src/` and `test/` → full run |
| **Test infrastructure** | A change to a factory or a shared conftest affects every test that uses it | Fixture/support files → run all tests transitively importing them |

The governing policy:

> **Selection on PR pushes, full suite on merge to the integration branch, plus a nightly full run
> under coverage that regenerates the map.** Selection buys per-push latency, never per-release
> confidence.

A selection that omits a test is only detectable by having run the omitted test. Measure the miss
rate: for a sample of merge-time full runs, record any failure whose test was *not* in the PR's
selection. Non-zero and stable means the escape-hatch list has a gap; find it before trusting the
selector further.

### Prioritization criteria

Each criterion below is a scalar per test; combine as a weighted sum, then order descending.

| Criterion | Computation | Signal strength | Failure mode |
|-----------|-------------|-----------------|--------------|
| **Recent failure history** | Fails in last N runs / N, with exponential decay (e.g. half-life 14 days) | **Highest in practice** — faults cluster in the same tests and files | Chronically flaky tests dominate the front of the queue and teach people to ignore early failures. Exclude quarantined tests from this signal |
| **Code churn of covered code** | Sum of commits (or lines changed) in the last 30 days over the functions this test covers | High | Rewards actively refactored but well-understood code; a stable module with a fresh subtle bug sinks to the bottom |
| **Diff proximity** | 2 if the test covers a changed function, 1 if it covers a changed file, 0 otherwise | High, and free if you already built the selection map | Only meaningful for the current change; useless for scheduled full runs |
| **Additional-coverage greedy ordering** | Pick the test covering the most not-yet-covered elements; mark covered; repeat (Rothermel's *additional* strategy) | Medium; best-known coverage-only heuristic | Optimizes coverage breadth, not fault likelihood. Ties broken arbitrarily. Recompute cost is O(tests × elements) |
| **Execution cost** | Rolling median wall-clock, per shard | Used as a *divisor*, not a rank | Ranking purely by speed front-loads trivial tests that never fail |
| **Business risk of covered feature** | Manual tier from the Part 2 scoring table, attached to the module | Medium, and stable | Human-maintained; goes stale after reorgs. Re-score on the cadence below |
| **Age since last execution** | Runs since this test last executed | Low, but essential as an anti-starvation term | Without it, selection + prioritization can leave a test unrun for months, then it fails and nobody knows which of 400 commits did it |

A defensible default score, normalized to [0,1] per term:

```
score = (0.35 × failure_history)
      + (0.25 × diff_proximity)
      + (0.15 × churn)
      + (0.10 × business_risk)
      + (0.10 × additional_coverage)
      + (0.05 × staleness)
score_per_second = score / max(median_duration_s, 0.05)
```

Order by `score_per_second`. The division is what makes a fast, moderately suspicious test outrank a
slow, slightly-more-suspicious one — you are maximizing detected faults per unit of wall clock.

### APFD — measuring whether an ordering is any good

**Average Percentage of Faults Detected** (Rothermel, Untch, Chu, Harrold) scores a test ordering
against a known fault set. For a suite of `n` tests and `m` faults, where `TF_i` is the position in
the ordering of the first test that detects fault `i`:

```
APFD = 1 − (TF_1 + TF_2 + ... + TF_m) / (n × m)  +  1 / (2n)
```

Range is roughly 0 to 1; higher is better. 1.0 means every fault was caught by the first test.

**Worked calculation.** Five tests `T1..T5`, four faults `F1..F4`. Detection matrix:

| Fault | Detected by |
|-------|-------------|
| F1 | T3 |
| F2 | T1, T3 |
| F3 | T4, T5 |
| F4 | T2, T3, T4 |

Ordering A (declaration order `T1,T2,T3,T4,T5`): TF = F1→3, F2→1, F3→4, F4→2. Sum = 10.

```
APFD_A = 1 − 10/(5×4) + 1/10 = 1 − 0.50 + 0.10 = 0.60
```

Ordering B (`T3,T4,T1,T2,T5`): TF = F1→1, F2→1, F3→2, F4→1. Sum = 5.

```
APFD_B = 1 − 5/20 + 0.10 = 1 − 0.25 + 0.10 = 0.85
```

Ordering B surfaces the same four faults far earlier — the practical payoff is that a developer
cancels the run and starts fixing after ~2 tests instead of ~4.

**The limitation that matters:** APFD requires a *known* fault set, so it can only be computed
retrospectively — over historical defects with known detecting tests, or over seeded/mutant faults.
It is a tool for evaluating candidate orderings offline, not a live production metric. Cost-aware
variants (APFD_c) weight by test execution time and fault severity; prefer APFD_c when test
durations vary by more than about an order of magnitude.

> For generating the fault set APFD needs, see [defect-seeding-and-mutation-testing.md](defect-seeding-and-mutation-testing.md).

### ML-based prioritization, honestly

Published industrial work (Facebook's predictive test selection, Google's TAP work, Microsoft's
build-failure prediction, the RETECS reinforcement-learning line) reports real gains: typically
"run 30–40% of tests, catch 90–95%+ of failures on the first run, catch the rest at merge." Those
are honest numbers from teams running millions of test executions daily.

Three things to know before adopting one:

1. **Most of the signal is failure history.** Published feature-importance analyses repeatedly put
   historical failure rate of the test and the changed file's failure association at the top, with
   distance-in-the-dependency-graph second. Churn, authorship, and file-type features add
   comparatively little.
2. **You need volume.** These models are trained on years of run data at a scale most repos do not
   have. A model trained on a few thousand runs mostly learns your flaky tests.
3. **The model's errors are silent.** A heuristic that skips the wrong test is auditable — you can
   read the rule. A model that skips the wrong test gives you nothing to read.

Recommendation: implement the weighted heuristic above, measure APFD_c against last quarter's real
defects, and reach for a model only when the heuristic plateaus *and* you have the run volume to
train and the merge-time full run to catch its mistakes.

### Minimization — deleting tests as an engineering act

Deleting tests is legitimate and under-practiced; it is also the easiest way to fake a green suite.
Both facts are true, which is why deletion needs evidence and a record rather than a rule.

**A test is a deletion candidate if any of these hold:**

| Criterion | Evidence required |
|-----------|-------------------|
| Kills no mutant the rest of the suite doesn't already kill | Mutation run with and without the test, on the covered module; identical surviving-mutant set |
| Permanently flaky with no owner | ≥ 30 days quarantined, flake-triage log entry with no root cause, owning team disbanded or disclaims it |
| Asserts framework or third-party behavior | The assertion would fail only if the framework broke — e.g. testing that Ecto's `changeset/2` validates a `validate_required` you just declared, or that `JSON.stringify` round-trips |
| Duplicates a stronger test at a lower layer | The lower test covers the same functions with strictly more specific assertions; name it explicitly |
| Tests a deleted feature or an unreachable branch | The covered code is gone or provably dead |

**Not deletion criteria:** slow, ugly, hard to understand, or currently failing. Those are
refactoring or fixing work — see [test-smells-and-refactorings.md](test-smells-and-refactorings.md).

**Governance.** Deletion is a PR like any other, with three additions:

1. The PR body states the criterion and pastes the evidence (mutation diff, quarantine log link).
2. The reviewer is someone who did not write the deletion and owns the covered code.
3. A row is appended to a durable deletion log: date, test id, criterion, evidence link, approver.
   When a defect escapes six months later, escape analysis reads this log first.

The log is the thing that makes deletion legitimate. Without it, "we deleted redundant tests" and
"we deleted the tests that were failing" are indistinguishable in the git history.

---

## Part 2 — Risk-Based Test Allocation

Test effort is finite. Spread it evenly and you over-test the settings page and under-test billing.
Score modules, then spend proportionally.

### The scoring model

**Risk = Likelihood × Impact × Detectability**, each on a 1–5 scale, product range 1–125.

| Score | **Likelihood** (defect will occur) | **Impact** (if it does) | **Detectability** (how hard to notice — *higher = harder*) |
|-------|-----------------------------------|-------------------------|------------------------------------------------------------|
| 1 | Stable, unchanged 6+ months, simple | Cosmetic; user unaffected | Crashes loudly, pages on-call within a minute |
| 2 | Occasional edits, well-understood | Minor annoyance, easy workaround | Errors in logs and dashboards; noticed within a day |
| 3 | Regular change, moderate complexity | Feature unusable for some users | Surfaces as user complaints within a week |
| 4 | High churn, complex, or many integrations | Revenue loss, broad outage, or blocked workflow | Only found via manual audit or reconciliation |
| 5 | New, rewritten, or unowned; heavy concurrency | Data loss/corruption, security breach, regulatory exposure | Silent — wrong-but-plausible output that nobody questions |

### Detectability is the underused factor

Most teams score likelihood and impact and stop. That systematically over-invests in loud failures
and under-invests in quiet ones. A crash is *self-reporting*: production tells you within minutes,
free of charge. Silent wrongness has no such feedback channel — the only way you ever find out is a
test, an audit, or a customer noticing a number is wrong months later.

Concrete silent-failure classes that deserve detectability 4–5:

- **Wrong-but-plausible calculation** — tax at 8.1% instead of 8.25%, proration off by one day,
  currency rounding that accumulates. Every value looks like a number, so nothing alarms.
- **Silent permission leak** — an authorization check that returns the full record set instead of
  the scoped one. The response is 200 with valid-looking data; only the wrong *user* is served.
- **Data corruption on write** — a migration that truncates a field, an encoding mismatch that
  mangles non-ASCII names. The write succeeds; the damage is discovered at read time, later.
- **Dropped async work** — a job that fails and is not retried, an event handler that swallows an
  exception. Nothing is wrong on any screen; things merely never happened.
- **Degraded-but-working fallback** — a cache miss path that returns stale data indefinitely.

Corollary worth stating plainly: **a high-impact module that fails loudly may need less test
investment than a medium-impact module that fails silently.** Production monitoring is a detection
mechanism, and where it works, tests can be thinner. Where it cannot work — because the output is
plausible — tests are the only detector you have.

### Worked scoring table

An order-management system, seven modules:

| Module | L | I | D | Score | Rank | Rationale |
|--------|---|---|---|-------|------|-----------|
| Pricing & discounts | 4 | 4 | 5 | **80** | 1 | High churn (promos change weekly); wrong totals are plausible numbers — silent |
| Payment reconciliation | 3 | 5 | 5 | **75** | 2 | Ledger drift is silent until month-end close; financial impact |
| Auth / permissions | 2 | 5 | 4 | **40** | 3 | Stable code, but an over-broad scope returns valid-looking 200s |
| Inventory sync | 4 | 3 | 3 | **36** | 4 | Frequent integration changes; oversell surfaces as complaints in days |
| Checkout flow (UI) | 3 | 4 | 2 | **24** | 5 | High impact but fails loudly — errors, funnel-drop alerts fire fast |
| Notification service | 3 | 2 | 3 | **18** | 6 | Missing email is annoying; detected by support volume |
| Admin settings page | 2 | 2 | 2 | **8** | 7 | Low everything |

Note what the detectability column does: checkout ranks *below* auth despite equal-or-higher impact,
because checkout breakage announces itself and a permission leak does not.

### Score → tier and technique

| Score band | Investment | Techniques | CI tier |
|-----------|-----------|------------|---------|
| **60–125** | Deepest. Mutation-score gate, property tests, explicit adequacy target | Property-based tests on invariants (totals, ledger balance); mutation testing gated in CI; OATS over the flag matrix; golden tests for calculated output | Every push, blocking |
| **30–59** | Solid. Branch coverage target, contract tests at every boundary | Example-based tests with boundary-value analysis; consumer-driven contracts; authz matrix tests for the permission surface | Every push, blocking |
| **15–29** | Standard. Happy path + main error paths | Example-based unit tests; one E2E through the critical journey | Push for units, merge for E2E |
| **1–14** | Minimal. Smoke only | One smoke test that the page renders and saves | Nightly |

Mapping from score band to reference: 60+ modules should get [property-based-testing.md](property-based-testing.md)
and [defect-seeding-and-mutation-testing.md](defect-seeding-and-mutation-testing.md) treatment;
30–59 gets [contract-and-integration-testing.md](contract-and-integration-testing.md) and
[combinatorial-testing-oats.md](combinatorial-testing-oats.md).

> For deciding which *layer* the resulting tests live at, see [test-strategy-and-architecture.md](test-strategy-and-architecture.md).

### Re-scoring cadence

Quarterly by default, and immediately on any of these triggers:

| Trigger | Why | What changes |
|---------|-----|--------------|
| Production incident in the module | The scores were wrong — that is what the incident proves | Raise likelihood, and raise detectability if the incident was found by a customer rather than an alert |
| New external integration | New failure modes, new silent paths | Raise likelihood; add contract tests |
| Ownership change or team disbanded | Unowned code accumulates defects and nobody notices | Raise likelihood by 1 until a new owner has been on it a quarter |
| Rewrite or major refactor | New code, old assumptions | Likelihood 5 for one quarter |
| New monitoring / alerting shipped | Detection genuinely improved | *Lower* detectability — and reclaim the test budget elsewhere |
| Regulatory or contractual change | Impact changed without any code changing | Raise impact |

Record scores in the audit worksheet (`assets/test-suite-audit-worksheet.md`) so the delta between
quarters is visible.

### Worked example — one sprint, Parts 1 and 2 together

Sprint changes: (a) a discount-stacking rule in `pricing/discount.ex`, (b) a copy fix in
`admin/settings_live.ex`, (c) a new field on the inventory sync payload.

| Change | Module score | Selection (what runs on push) | Prioritization (order) | Extra investment |
|--------|-------------|-------------------------------|------------------------|------------------|
| Discount rule | 80 | Coverage map selects 46 pricing tests + always-run contract set (12) | Discount tests first (diff proximity 2, failure history high — this module failed 3× in 30 days) | Score ≥60: add a property test that a discount stack never yields a negative total or exceeds the cap; require the mutation score on `discount.ex` not to drop |
| Settings copy | 8 | Diff map selects 3 settings tests; dependency graph adds none | Bottom of queue; nothing else touches it | None. A copy change to a score-8 module does not earn a new test |
| Inventory payload field | 36 | Map selects 21 inventory tests; **schema file changed → contract tests forced full-run** | Contract tests first (they can fail the deploy), then inventory units | Score 30–59: extend the consumer-driven contract; add boundary cases for the new field's null/max values |

The two systems compose cleanly: Part 2 decides how much test *exists* per module and of what kind;
Part 1 decides which of it runs on this push and in what order. Note the escape hatch firing on
change (c) — a schema change defeats the coverage map, so the always-run rule overrides selection.

---

## Part 3 — Failure And Defect Triage At Queue Level

### Build-failure intake

The decision to make within minutes of a red pipeline is *which kind of red this is*, because that
determines who is woken up. Diagnosing the individual failure comes after.

| Category | Fast tell | Owner | Time-to-decision | Action |
|----------|-----------|-------|------------------|--------|
| **Real regression** | Fails deterministically on rerun; the diff plausibly touches it | Author of the triggering commit | 10 min | Fix forward or revert. Revert if the fix is not obvious within 30 min |
| **Flake** | Passes on rerun with no code change; test appears in the flake log | Test owner (not the pusher) | 5 min | Rerun once, log it, quarantine on second occurrence. See [flaky-tests-and-determinism.md](flaky-tests-and-determinism.md) |
| **Environment** | Multiple unrelated jobs fail together; failure is in setup, not assertions | Build/infra owner | 5 min | Do not rerun blindly — fix the environment, then rerun all affected |
| **Test defect** | The test is wrong; production behavior is correct | Test owner | 30 min | Fix the test. Never silence it to unblock without a ticket |
| **Stale expectation** | Behavior intentionally changed; the assertion encodes the old contract | Author of the behavior change | 15 min | Update the assertion in the same PR that changed the behavior — and check whether it was a *contract* others depend on |
| **Infrastructure** | Runner OOM, disk full, registry timeout, network | Platform team | 5 min | Retry once; escalate if reproducible. Track separately from flake — different fix |

Intake decision tree:

```
red pipeline
├─ do multiple unrelated jobs fail?      → environment / infrastructure
├─ does it reproduce on rerun, same job? 
│   ├─ no  → flake (log; 2nd occurrence ⇒ quarantine)
│   └─ yes
│       ├─ does it reproduce on the parent commit too?  → pre-existing; not this PR
│       └─ no
│           ├─ is production behavior correct?  → test defect or stale expectation
│           └─ no                                → real regression
```

> For the actual diagnosis once categorized, see [test-debugging-and-triage.md](test-debugging-and-triage.md).

Track the mix. A month where 60% of red builds are flakes is a suite problem, not a triage problem,
and no amount of triage discipline fixes it.

### Stop-the-line

Policy: a red integration branch blocks all merges until it is green. It works because it makes the
cost of breaking the build immediate and social rather than deferred and diffuse — the alternative
is a branch that is red for weeks, at which point nobody reads the results and the suite has stopped
being a signal at all.

It is only survivable with all four preconditions:

| Precondition | Threshold | If missing |
|--------------|-----------|------------|
| Fast suite | Blocking tier under ~10 min | Every break costs the whole team an hour; people route around the policy |
| Low flake rate | < 1% of runs red for flake reasons | The line stops for noise; the policy is discredited within a month |
| Clear ownership | Every test maps to a team | Nobody fixes it; the line stays stopped |
| A revert culture | Revert is normal and blameless, not an insult | People "fix forward" for hours while everyone waits |

Escape valve: a documented, time-boxed override (a named person may merge with a linked ticket), used
rarely and counted. If it is used more than once a week, a precondition has failed — fix that instead.

### Severity vs priority

These are different axes and conflating them produces indefensible queues.

- **Severity** — a property of the *defect*: how bad the consequence is when it occurs. Assessed by
  whoever reproduces it. Does not change because of business context.
- **Priority** — a property of the *work*: when we will fix it, given severity, frequency, workaround
  availability, blast radius, customer commitments, and cost of fix. Assessed by whoever owns the
  queue. Changes freely as context changes.

| Severity | Definition |
|----------|------------|
| **S1 — Critical** | Data loss or corruption, security breach or authz bypass, total outage, or financial calculation wrong in production. No workaround |
| **S2 — Major** | A primary user workflow is blocked or produces incorrect results for a significant user segment. Workaround exists but is painful |
| **S3 — Moderate** | A secondary feature is broken or degraded; a reasonable workaround exists |
| **S4 — Minor** | Cosmetic, copy, or an edge case with negligible consequence |

| Priority | Definition |
|----------|------------|
| **P0** | Stop current work. Fix now, ship out-of-band |
| **P1** | This sprint, before new feature work |
| **P2** | Scheduled — next sprint or the one after |
| **P3** | Backlog. Fix opportunistically or when touching the code |

Matrix (defaults, overridable with a written reason):

| | **S1** | **S2** | **S3** | **S4** |
|---|---|---|---|---|
| **Affects many, no workaround** | P0 | P0 | P1 | P2 |
| **Affects many, workaround exists** | P0 | P1 | P2 | P3 |
| **Affects few, no workaround** | P0 | P1 | P2 | P3 |
| **Affects few, workaround exists** | P1 | P2 | P3 | P3 |

Disagreements this resolves:

- *"It's S1 so it must be P0."* No — an S1 data-corruption bug that requires a nine-step admin-only
  sequence nobody performs is S1/P1. Severity stays high because the consequence is severe;
  priority reflects that it is not happening.
- *"Nobody's complained, so it's S4."* No — absence of complaints is a detectability fact, not a
  severity fact. Silent corruption generates no complaints by definition.
- *"It's easy to fix, so bump it up."* Cost of fix belongs in priority, never in severity. Note it,
  but do not launder it as impact.
- *"Our biggest customer reported it."* Legitimate priority input. Not a severity input.

Rule: **severity is never edited to change scheduling.** If the queue needs to change, change the
priority and write down why.

### Defect intake

A triageable report contains, at minimum:

| Field | Why it must be there |
|-------|---------------------|
| Environment + version/commit | Determines whether it is already fixed |
| Exact steps to reproduce | Without these, triage is guesswork |
| Expected vs actual | Distinguishes a defect from a misunderstanding |
| Frequency (always / sometimes / once) | A priority input, and a flake tell |
| Blast radius (users, tenants, records affected) | The other priority input |
| Evidence — logs, request id, screenshot, trace | Shortens diagnosis from hours to minutes |

**The reproduction requirement, and its exception.** Default: unreproducible reports go to a
`needs-info` state, not to closed. But refusing to act on unreproducible reports discards exactly the
signal you most need — the silent, intermittent, environment-specific class from the detectability
discussion. Handle them:

1. Keep them open in a distinct state with an explicit expiry (e.g. 30 days) rather than closing.
2. Cluster them (below). Three unreproducible reports with the same shape are one reproducible bug
   whose trigger you have not identified.
3. Convert the gap into observability work: if you cannot reproduce it because you lack a request id
   or a state dump, ship the logging. That ticket is the fix for now.
4. Close with a stated reason ("no recurrence in 30 days, added trace logging in #1234"), never
   silently.

### Duplicate detection and clustering

Recognizing that N reports are one root cause is most of the value of a triage pass.

| Report type | Clustering key | Tooling approach |
|-------------|---------------|------------------|
| Crash reports | Normalized stack-trace prefix — top N frames after stripping addresses, line numbers, and framework frames | Hash the normalized prefix; group by hash. Sentry/Crashlytics do this; tune the frame count if groups are too coarse or too fine |
| Fuzzer findings | Sanitizer report type + crashing function + normalized trace | Most fuzzers deduplicate by coverage-edge signature, which under-merges. Re-cluster by trace before filing. See [fuzz-testing.md](fuzz-testing.md) |
| Test failures | Test id + normalized assertion message | One broken shared fixture produces 200 "failures" and one defect |
| User reports | Same endpoint + same error class + overlapping time window | Search before filing; link rather than merging so reporter counts survive |

Two failure modes, both costly: **under-merging** floods the queue and hides the one real bug among
forty duplicates; **over-merging** closes a distinct bug as a duplicate and it ships. When unsure,
link as "possibly related" rather than merging, and re-evaluate after the first fix — if reports
continue, the merge was wrong.

Cluster size is itself a priority input: forty reports of the same defect is a frequency signal.

### Escape analysis

The feedback loop that makes everything above improve. For **every** defect that reached production,
ask which test should have caught it, at which layer, and why it did not exist or did not fail.

Form fields:

| Field | Notes |
|-------|-------|
| Defect id, severity, date found, date introduced | The introduce→detect gap is your mean-time-to-detect input |
| How it was found | Customer / monitoring / internal use / audit — this is the detectability score, measured |
| Root cause | The code-level cause, not "developer error" |
| **Which layer should have caught it** | Unit / integration / contract / E2E / property / fuzz / load. Pick exactly one — the cheapest layer that could have |
| **Why it did not** | Choose from the fixed list below. Free text here destroys the aggregate |
| Remediation | The specific new or changed test, with a link |
| Accepted risk? | If no test is being added, why, and who signed off |

The "why it did not" list is fixed so the aggregate is countable:

| Code | Meaning | Systemic fix when this code dominates |
|------|---------|--------------------------------------|
| `NO_TEST` | No test covered this path at all | Coverage gap — see [coverage-and-adequacy.md](coverage-and-adequacy.md) |
| `WEAK_ASSERTION` | The path executed; the assertion was too loose to fail | Mutation testing on the module |
| `WRONG_LAYER` | Tested with a double that did not behave like the real thing | Contract tests at that seam; see [test-doubles-and-mocking.md](test-doubles-and-mocking.md) |
| `MISSING_CASE` | The partition or boundary was never enumerated | Boundary-value analysis, OATS, property tests |
| `ENV_DIFFERENCE` | Passed in test, failed in prod — config, data volume, timezone, locale | Make the test env faithful in that dimension |
| `NOT_SELECTED` | The test existed and would have failed, but selection skipped it | An escape hatch in Part 1 has a gap. Fix the selector |
| `QUARANTINED` | The test existed, was failing, and was muted | Quarantine policy failure |
| `ACCEPTED_RISK` | Known and deliberately untested | Confirm the sign-off is still valid |

**The rule: every escape produces either a new test or a documented accepted risk.** No third
outcome. "We'll be more careful" is not a remediation.

The aggregate is the point. Twelve escapes coded `WEAK_ASSERTION` says start a mutation-testing
program; twelve coded `ENV_DIFFERENCE` says fix the test environment and no amount of new tests will
help. Field escape rate is rung 7 of the Adequacy Ladder — the only rung that measures the suite
against what production actually breaks on, and the only one that is a lagging indicator you cannot
game.

> For turning escape-analysis output into scheduled work and closing the loop, see **sdlc-engineer**.

### Metrics: which are worth tracking, which get gamed

| Metric | Definition | Verdict | Note |
|--------|-----------|---------|------|
| **Escape rate** | Production defects per release (or per KLOC changed) | **Track** | The outcome metric. Hard to game without actually improving |
| **Mean time to detect** | Introduce → detect, from escape analysis | **Track** | Distinguishes "we don't catch bugs" from "we catch them slowly" |
| **Flake rate** | Runs red for non-defect reasons / total runs | **Track** | Gates stop-the-line; directly predicts whether people trust the suite |
| **Suite runtime (p50/p95, per tier)** | Wall clock to feedback | **Track** | Drives every selection decision. Use p95 — p50 hides the shard that always straggles |
| **Defect removal efficiency** | pre-release defects / (pre-release + post-release), over a window | **Track**, with care | Good directional signal; the denominator moves late as escapes arrive, so read it on a lagging window |
| **Mutation score on high-risk modules** | Killed / (total − equivalent) | **Track, scoped** | Meaningful per-module; a repo-wide number is noise |
| **Test count** | Number of tests | **Gamed** | Rises fastest when people add assertion-free or duplicated tests. Says nothing about detection |
| **Raw line coverage %** | Lines executed | **Gamed** | Rung 2 of the ladder. Executed ≠ verified; an assertion-free suite reaches 100% |
| **Bugs closed per week** | Throughput of the queue | **Gamed** | Rewards closing easy and unreproducible tickets. Says nothing about defects prevented |
| **Time to close a bug** | Open → closed | **Gamed** | Optimized by closing as "cannot reproduce" — which destroys the intake signal above |

The discriminator: a metric is worth tracking when the cheapest way to improve it is to do the real
work. Escape rate goes down only by catching more defects earlier. Coverage percentage goes up by
writing a test with no assertions in about ninety seconds.

Track escape rate, flake rate, and p95 suite runtime as the standing three. Everything else is
diagnostic, pulled when one of those three moves.
