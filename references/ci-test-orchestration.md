# CI Test Orchestration

How the suite is organized to run in CI: tiering by time budget, sharding and parallelism,
selecting the affected subset for a diff, ordering strategy, flaky-test handling, and what
reporting makes the suite's health visible instead of a black box. Read this when a suite is
slow, a merge queue is backed up, or nobody can say which tests are load-bearing versus decor.

> This file covers *which tests run, when, and how they are organized* — the test-suite side.
> For pipeline mechanics, build caching, container build speed, and deploy gating, see
> **devops-engineer**.

## Test Tiering

A tier is a time budget with a failure policy attached. Every test belongs to exactly one tier
per trigger event; a test can appear in more than one trigger (a fast unit test runs pre-commit,
pre-push, and in the merge queue).

| Tier | Trigger | Budget | What runs | Failure policy |
|------|---------|-------:|-----------|-----------------|
| **Pre-commit** | `git commit` hook | seconds | Lint, format check, changed-file unit tests only | Blocking — commit refused |
| **Pre-push / PR fast** | push to a PR branch | < 5 min | Unit tests (all, in-process parallel), fast integration tests, changed-package build | Blocking — PR marked failing |
| **PR full** | PR opened/updated, before merge-eligible | < 15 min | Full unit + integration suite, contract tests, affected-service E2E smoke | Blocking — required check |
| **Merge queue** | batch entering the queue | < 15 min | Full suite re-run against the merged result (not just the branch tip) | Blocking — ejects the batch on failure |
| **Nightly** | cron, off-peak | 1-3 hr | Full E2E matrix, mutation testing on changed modules, dependency audit | Reporting — files a ticket, does not block |
| **Weekly** | cron, low-traffic window | hours | Fuzz campaigns, soak/load tests, full mutation run, cross-browser/OS matrix | Reporting — dashboard + paged review |

The pre-commit and pre-push tiers exist to catch mistakes before they cost a reviewer's
attention, not to prove correctness — that is what PR full and merge-queue are for. Do not put
anything with external I/O or non-trivial fixture cost in pre-commit; it will get skipped with
`--no-verify` within a week.

> For which techniques are risk-appropriate for the "PR full" tier versus nightly, see
> [test-strategy-and-architecture.md](test-strategy-and-architecture.md).
> For mutation testing on a schedule versus incrementally, see
> [defect-seeding-and-mutation-testing.md](defect-seeding-and-mutation-testing.md).

## Test-Aware CI/CD Pipeline Design

The pipeline shape — how test stages relate to build and deploy, and to each other — is a testing
decision even though the YAML lives next to devops-owned build/cache/registry config. This section
covers that shape; caching strategy, layer reuse, and registry mechanics stay with
**devops-engineer**.

**Topology: fail-fast serial vs. fan-out parallel.** A serial pipeline (lint → unit → integration
→ contract, each stage gating the next) gives the fastest possible red on the *first* problem, at
the cost of hiding every later-stage problem until that one is fixed and the pipeline re-runs. A
fan-out pipeline (lint, unit, integration, and contract as independent parallel jobs, all reported
together) gives full information in one run — every failing stage shows up at once — at higher
compute cost since later stages run even when an earlier one would have failed fast.

- **Pre-commit / pre-push**: fail-fast, serial. The stages are cheap, feedback needs to be
  instant, and a developer fixing lint errors doesn't need to know the unit tests also broke on
  the same push — they'll find out on the next one.
- **PR full**: fan-out. A reviewer (human or the merge-queue) wants the complete picture in one
  pass; making a contributor discover their contract-test failure only after fixing an unrelated
  integration-test failure costs a full round trip for no reason at this budget.

**Gate placement relative to build and deploy.** Each gate answers a different question and
belongs at the point where its answer is cheapest to get and most useful to block on:

- **Lint / type check before test** — a syntactically or structurally broken change should never
  reach a test runner; failing here is near-instant and produces the clearest error.
- **Unit before integration before contract** — cheaper, more numerous, more localized checks run
  first so a broad failure doesn't wait behind a slow integration suite to be reported.
- **Consumer-driven contract verification before deploy** — a provider must not deploy a version
  that breaks a contract an already-deployed consumer depends on. The Pact `can-i-deploy`
  pattern — query the broker "can version X of this provider be deployed given every consumer
  currently in production" — is the canonical shape: it turns contract compatibility into an
  automated deploy gate rather than a hope.
- **Smoke tests after deploy** — a small, fast, high-confidence subset (login works, the primary
  read path returns 200, the queue consumer processes one message) run against the just-deployed
  environment before it takes full traffic, distinct from the pre-deploy suite because it is the
  only stage that observes the *actual* deployed artifact in its *actual* environment.

**Merge queues / merge trains.** A suite that passes on a PR branch (rebased against main from
yesterday) can fail once merged, because two independently-green PRs can conflict *semantically*
even with no textual merge conflict — PR A removes a field a test still reads, PR B adds a caller
of that field, neither PR's branch saw the other's change. A merge queue exists specifically to
close this gap: it builds and tests the *hypothetical merged result* of each batch before it
lands, ejecting the offending PR from the batch on failure rather than discovering the break on
`main` after the fact. The merge-queue tier must therefore run the full suite (never a selected
subset — see the pointer below) against the merge commit, not the branch tip.

**Post-deploy verification as part of the test strategy.** Testing does not stop at merge:

- **Smoke tests** immediately post-deploy, as above.
- **Synthetic monitoring** — the same or an adjacent subset of tests, scheduled to run
  continuously against production (every few minutes) rather than once per deploy. This is a test
  suite whose trigger is a clock, not a commit, and whose failure alerts on-call rather than
  blocking a PR.
- **Progressive-delivery gates** — canary analysis (comparing error rate, latency, and
  business-metric deltas between a canary slice and baseline on real traffic) as an automated
  pass/fail that gates traffic ramp-up, not a human eyeballing a dashboard. Tools like Argo
  Rollouts' analysis templates or Flagger wire this directly into the deploy pipeline: a canary
  that regresses the configured metrics is rolled back automatically.

**Ephemeral per-PR environments.** Standing up a full environment per PR (via preview
environments, ephemeral namespaces, or review apps) enables running E2E and DAST scans against a
real, isolated deployment of *this diff specifically*, rather than a shared staging environment
that a dozen PRs are already contending for. The cost is real: environment boot time adds to the
PR-full budget, and every ephemeral environment needs the same seed data problem solved as
production-adjacent staging — an automated seed step (the fixture seams pattern from UI testing,
generalized to the whole environment) rather than a manually curated staging dataset that nobody
remembers how to regenerate. Reserve ephemeral environments for the PR-full or nightly tier;
booting one per pre-commit push is never worth the latency.

**Artifact and environment provenance.** The build that was tested must be the build that
deploys — building twice (once to test, again to release) risks a divergent artifact from
environment differences, a dependency that re-resolved to a new version between builds, or a
compiler/toolchain version drift. Build once, tag the artifact with the commit SHA, run every test
stage against that exact artifact, and promote the same artifact through environments rather than
rebuilding at each stage. This is a correctness property of the pipeline, not an optimization —
"tested build A, shipped build B" is a real and common root cause of "but it passed CI" incidents.

| Gate / stage | Blocking? | Typical budget | Protects against |
|---|---|---|---|
| Lint / type check | Yes | seconds | Structurally broken diffs reaching test runners |
| Unit tests | Yes | seconds-minutes | Logic regressions, cheapest and most numerous checks |
| Integration tests | Yes | minutes | Cross-component wiring breaks |
| Contract verification (`can-i-deploy`) | Yes, pre-deploy | seconds-minutes | Provider changes breaking a live consumer |
| Merge-queue full re-run | Yes | < 15 min | Semantic conflicts between independently-green PRs |
| Post-deploy smoke test | Yes — auto-rollback on failure | seconds-minutes | Deploying a build that doesn't come up correctly |
| Synthetic monitoring | Alerts, does not block a deploy already live | continuous | Production drift, third-party dependency degradation |
| Canary analysis | Yes — gates traffic ramp | minutes-hours | A regression that passed every prior gate but shows up under real traffic |
| E2E / DAST in ephemeral env | Reporting, or blocking if in PR-full | minutes | Full-stack and security regressions isolated to this diff |

> For fixture and data-seeding patterns applicable to ephemeral environments, see
> [fixture-management.md](fixture-management.md) and [ui/fixture-seams.md](ui/fixture-seams.md).
> For Pact broker workflows and consumer-driven contract mechanics in depth, see
> [contract-and-integration-testing.md](contract-and-integration-testing.md).
> For canary/progressive-delivery metrics and load-profile design, see
> [performance-and-load-testing.md](performance-and-load-testing.md).
> For registry, caching, and build-artifact mechanics underlying "build once, promote everywhere,"
> see **devops-engineer**.

## The Feedback-Latency Argument

The cost of a slow PR suite is not the minutes it runs — it is the **context switch** it forces.
An engineer who pushes and gets a result in 4 minutes stays on the same problem: they watch the
run, see red, fix it, and land. An engineer who pushes into a 40-minute suite starts a second
task while waiting. When the result comes back — usually a fixture-cost regression or an
off-by-one they'd have caught immediately — reloading the original context costs 10-20 minutes
on its own, often more than the test run did.

Model it as **context switches per engineer per day**, not minutes of CI time:

- At 4 minutes, an engineer can iterate on the same PR 5-6 times in a sitting without ever
  leaving flow. Feedback arrives inside their working memory's retention window.
- At 40 minutes, each PR gets one push per sitting. A red result the next morning means
  re-deriving what the diff was trying to do before you can even read the failure.
- Below roughly 10 minutes, most engineers wait. Above it, most engineers switch tasks — this is
  an empirical threshold worth measuring per team, not a universal constant, but 10-15 minutes is
  the commonly observed knee.

A 40-minute PR suite and a 4-minute PR suite are different products even when they run identical
assertions: one is a design-time collaborator, the other is an overnight batch job wearing a PR
badge. Budget tiers accordingly — push everything that does not need to be synchronous into
merge-queue or nightly rather than accepting a slow "full" tier as normal.

## Sharding and Parallelism

Splitting a suite across N workers only helps if the split is balanced — an 8-way shard where one
shard takes 12 minutes and the rest take 90 seconds runs in 12 minutes, not 90 seconds.

| Splitting strategy | Balance | Failure mode |
|---------------------|---------|--------------|
| **By file, round-robin** | Poor — file size is not runtime | One shard inherits every slow integration test |
| **By test count** | Poor — count is not runtime either | A shard of 50 fast unit tests vs. 50 DB-backed tests |
| **By historical timing data** | Good — the only one that stays balanced as the suite grows | Needs a timing store; cold-starts (new files) get a default weight until measured once |

Timing-based splitting requires persisting per-test (or per-file, if per-test is too granular for
the runner) duration from the last N runs and bin-packing shards to equalize predicted total time
— most CI-native test-splitting features (CircleCI test splitting, Buildkite test analytics,
`pytest-split`, Knapsack) do exactly this. Re-balance periodically; a module that used to be slow
and got optimized will otherwise keep hogging a full shard indefinitely.

**The long-pole problem.** However balanced the split, the wall-clock time of the whole job is the
slowest shard, not the average. If one E2E spec takes 8 minutes and everything else fits in
90 seconds, either split that one spec's cases across shards (test-level, not file-level,
sharding) or move it to a slower tier. A single long-pole test dictates your whole tier's budget.

**Shared-resource contention under parallelism.** Splitting workers turns single-writer
assumptions into races:

- **Database per shard/worker** — each worker needs its own database (or schema/namespace within
  one) so two workers do not commit-and-rollback into each other's transaction. Ecto's SQL
  Sandbox, pytest-xdist with per-worker Postgres templates, and Testcontainers-per-worker all
  solve this the same way: isolate the connection, not just the test.
- **Port allocation** — anything binding a fixed port (a mock HTTP server, a local queue) collides
  across workers. Bind to port 0 and read back the assigned port, or derive the port
  deterministically from the worker index.
- **Temp directories / files** — use the worker-scoped temp dir the framework provides
  (`tmp_path` in pytest, `System.tmp_dir!()` joined with a per-test UUID in ExUnit, a
  worker-suffixed dir in Jest) rather than a fixed path two workers can both touch.
- **External rate limits** — a real third-party sandbox API has one rate limit shared by every
  worker; parallelism can turn a passing suite into a 429-throttled one. Stub the boundary in
  parallel tiers; hit the real sandbox serially, in a dedicated contract-test job.

> For per-test database isolation mechanics (Ecto Sandbox, Postgres templates,
> transactional fixtures), see [fixture-management.md](fixture-management.md).

## In-Process Parallelism vs. Process-Level

Process-level sharding (separate CI jobs/containers) and in-process parallelism (one process runs
many tests concurrently on its own scheduler) solve the same problem at different granularity and
compose — shard across jobs, then parallelize within each job.

| Framework | Mechanism | Opt-in / opt-out | What makes a test unsafe for it |
|-----------|-----------|-------------------|----------------------------------|
| **ExUnit** | `async: true` per test module, cooperatively scheduled on the BEAM | Opt-in per module | Shared mutable state outside the SQL Sandbox (ETS table, GenServer, application env changed and not restored), unbounded `Process.sleep`-based timing, anything asserting on wall-clock ordering across modules |
| **pytest-xdist** | `-n auto`, separate OS processes, tests distributed by `--dist` strategy | Opt-out via `-p no:xdist` or `@pytest.mark.xdist_group` for tests that must co-locate | Module-level or session-scoped mutable fixtures shared across tests that end up in different workers; fixed ports/files; tests relying on collection order |
| **Jest** | Worker processes (`--maxWorkers`), one test *file* per worker by default | Opt-out with `--runInBand` | Shared singletons at module scope that are not reset between files in the same worker, `jest.mock` state bleeding across tests without `resetModules` |
| **Vitest** | Worker threads by default, forks available for stronger isolation | `pool: 'forks'` for tests needing OS-level isolation (native addons, unsafe global state) | Same as Jest, plus native modules with global C state that worker-thread isolation does not protect against |

**Fixture-isolation prerequisite in every case**: a test can run concurrently with others only if
its fixture is isolated *per test* (or per worker, with a scope that matches). Ecto's SQL Sandbox
in shared or manual mode gives each ExUnit process its own transaction; pytest needs
function/module-scoped fixtures instead of session-scoped mutable ones; Jest/Vitest need module
state reset between tests (`beforeEach` teardown, no shared top-level mutable object). Concurrency
does not create the isolation requirement — it just turns a latent Interacting Tests smell into a
CI failure that only reproduces under `-n auto`.

> For the isolation failure this produces when skipped, see the Erratic Test family in
> [test-smells-and-refactorings.md](test-smells-and-refactorings.md).

## Test Selection: Wiring Into a Tier

Test impact analysis maps tests to the source they exercise and runs only the subset touched by a
diff. Mechanically, that means one full run instrumented with per-test coverage (or a static
import/dependency graph as a coarser, cheaper alternative), a stored test → {files touched} map,
and a diff-time step that unions the changed files' test sets and hands that set to the runner
(`pytest --testmon`, a custom `jest --findRelatedTests` invocation, or an equivalent). Wire it into
pre-commit and pre-push, where a false negative costs minutes; never wire it into merge-queue,
which always runs the full suite regardless of diff.

> For selection algorithms, safety analysis, APFD and other prioritization metrics, minimization,
> and risk-based allocation, see
> [test-prioritization-and-triage.md](test-prioritization-and-triage.md). This file only covers
> which tier gets a selected subset versus the full suite.

## Ordering

Three ordering goals are each individually correct and mutually incompatible in a single run;
resolve by tier rather than picking one globally.

| Ordering | Goal | When |
|----------|------|------|
| **Randomized** (new seed each run) | Surface order-dependence (Erratic Test family) before it ships | Nightly, and periodically in PR full — log the seed so a failure is reproducible |
| **Failure-first** (`pytest --lf`/`--ff`, `--only-failures` equivalents) | Fastest possible local iteration on a known-red test | Local dev loop and pre-push, never nightly (defeats the point of surfacing new order issues) |
| **Slowest-first** | Balance shard start times — start the long poles first so they finish alongside the shards absorbing many small tests | Any sharded tier, orthogonal to the other two — apply it *within* a shard's assigned set |

Do not randomize order in the tier used for bisecting a flake — a moving target makes delta
debugging (see below) much harder. Pin the order (fixed seed) once you're actively isolating a
failure, then re-randomize once fixed.

> For the order-dependence failure mode itself, see the Erratic Test family in
> [test-smells-and-refactorings.md](test-smells-and-refactorings.md) and the "Order dependence"
> row of the Flake Taxonomy in `SKILL.md`.

## Flaky-Test Handling in CI

- **Quarantine lane**: a known-flaky test moves to a separate job that runs, reports, but does not
  block merge. Quarantine is not a fix — it is a tracked debt with an owner and an expiry date; a
  test that has been quarantined for a quarter without a fix attempt is a candidate for deletion.
- **Retry policy per tier**: a bounded retry (e.g., rerun failed tests once) is acceptable *only*
  in reporting tiers (nightly, weekly) to reduce noise in a dashboard, and only when every retry
  is logged as a retry, not silently absorbed into a green checkmark. Never retry in a blocking
  tier without a linked flake-ticket — an un-tracked retry is how flake rates climb invisibly.
- **Flake-rate visibility**: track pass/fail/retry outcome per test per run over time (not just
  the latest run) so a test that passes 95% of the time on rerun shows up as a 5% flake rate
  rather than "currently green."

> For classification, structural fixes, and quarantine/expiry policy in full, see
> [flaky-tests-and-determinism.md](flaky-tests-and-determinism.md).

## Reporting

- **JUnit XML as the lingua franca.** Nearly every CI dashboard, test-analytics service, and
  timing-based sharder consumes JUnit-format XML regardless of source language — Elixir
  (`ExUnit.Formatter` + `junit_formatter`), JS (Jest/Vitest `--reporters=junit`), Python
  (`pytest --junitxml`), and C/C++ (Ceedling/CMock, CTest) all emit it. Standardize on it even
  inside a polyglot monorepo so tooling doesn't fork per language.
- **Per-test history**: persist duration and outcome per test per run (not aggregated per suite)
  — this is the data that timing-based sharding, flake-rate tracking, and "which test got 40%
  slower this month" all depend on.
- **Standing artifacts**: publish top-10 slowest and top-10 flakiest tests as a recurring
  dashboard or PR comment, not a one-off report. Visibility is what gets a slow fixture or a flaky
  test scheduled for fixing instead of silently tolerated.
- **PR annotations**: diff-coverage (percentage of *changed* lines covered, not whole-file
  coverage — see the ratchet discussion in
  [coverage-and-adequacy.md](coverage-and-adequacy.md)) and a new-test summary (what test IDs are
  new in this diff) give reviewers a fast read on whether a behavior change shipped without a
  test.

## Gating Policy

The organizing principle: **block on deterministic signals, report on statistical ones.**

| Signal | Deterministic? | Gates merge? |
|--------|-----------------|--------------|
| Unit/integration test pass/fail | Yes | Yes |
| Lint / static type check | Yes | Yes |
| Diff-coverage ratchet (new/changed lines must meet a floor) | Yes | Yes |
| Contract test pass/fail | Yes | Yes |
| Mutation score (whole-suite or incremental) | No — same code can surface different survivors between runs if timing-sensitive mutants are involved | Reports; use as a trend, not a per-PR gate |
| Full security scan (SAST/DAST breadth run) | No — new CVE feeds and heuristic rules shift results independent of the diff | Reports; gate only on newly-introduced high-severity findings, not the whole corpus |
| Performance / load test | No — inherently noisy at the percentile level | Reports; gate only on a pre-agreed regression threshold with enough runs to be statistically meaningful |

A statistical signal gating every merge produces exactly the failure mode CI gating exists to
prevent: engineers routing around a check that fails for reasons unrelated to their diff. Keep
those signals visible and reviewed on a cadence, not blocking on a coin flip.

## Expensive Suites, Out of Band

Mutation testing (whole-suite), fuzzing campaigns, full E2E browser/OS matrices, and soak tests
cost minutes-to-hours per run and do not scale to "on every push." Schedule them nightly or
weekly, and pair each with **actionable alerting** — a link to the specific survivor, crash, or
regressed screen, not a link to a wall of log output:

- **Mutation testing** — nightly incremental (changed modules only) plus weekly full-suite;
  survivors filed as tickets, not silently accepted. See
  [defect-seeding-and-mutation-testing.md](defect-seeding-and-mutation-testing.md).
- **Fuzzing** — continuous, off the merge path entirely, running against a corpus that persists
  across runs; a new crash pages whoever owns the target. See [fuzz-testing.md](fuzz-testing.md).
- **Full E2E matrix** — nightly across browser/OS/viewport combinations; PR tier runs a single
  representative combination only. See [ui/index.md](ui/index.md).
- **Soak / load tests** — weekly or pre-release, never per-PR; a load test needs minutes of
  sustained traffic to mean anything, which is itself a tier violation for anything blocking.
  See [performance-and-load-testing.md](performance-and-load-testing.md).

## Suite Runtime Budget Management

A suite's runtime is a resource with a budget, and budgets erode by default as tests accumulate.

1. **Measure where the time goes** — per-test duration from the reporting data above, aggregated
   by fixture (which setup function shows up across the slowest 50 tests) rather than just by
   test name. The fixture is usually the actual cost center, not the assertion.
2. **The fixture-cost link** — a suite that got 3x slower over two quarters is almost always a
   fixture regression (a factory that started hitting the database, a shared setup that grew a
   network call), not 3x more tests. Fix the fixture once; every test using it gets faster.
3. **Deleting tests is a legitimate optimization** — a test with no distinct mutation-kill
   contribution (subsumed by another test's assertions, or testing a code path already deleted)
   is pure runtime cost with no adequacy benefit. Confirm via mutation score before deleting:
   remove the candidate, re-run mutation testing on its module, and check nothing goes uncaught.
4. **Set a runtime ratchet** — track total suite wall-clock time per tier over time and fail the
   build (or file a ticket) if it regresses past a threshold (e.g., 10% over a rolling 2-week
   baseline) without a corresponding increase in test count or coverage that justifies it. Without
   a ratchet, suite time only ever goes up — nobody's PR is the one that "made CI slow," but the
   sum of a hundred PRs each adding 3 seconds is a 15-minute suite a year later.

## Worked Example: Polyglot Monorepo Tier Configuration

A monorepo with Elixir/Phoenix services, a JS/TS + React frontend, and Python data-pipeline
services. Per-service path filters mean a PR touching only the frontend does not pay for backend
suites, and vice versa.

| Tier | Elixir | JS/TS | Python | Budget |
|------|--------|-------|--------|--------|
| **Pre-commit** | `mix format --check-formatted`, `mix credo --strict` on changed files | `eslint --fix`, `prettier --check` on changed files | `ruff check`, `black --check` on changed files | < 15 s |
| **Pre-push / PR fast** | `mix test --only unit` (async ExUnit, Sandbox in `:manual` mode), Dialyzer on changed apps only | `vitest run --changed` (unit + component), `tsc --noEmit` | `pytest -m unit -n auto` (xdist), `mypy` on changed modules | < 5 min |
| **PR full** | Full `mix test` (unit + integration, SQL Sandbox shared mode, async where safe), Pact provider verification | Full Vitest suite, Testing Library integration tests, Pact consumer tests, one Playwright smoke pass (Chromium only) | Full pytest (unit + integration, Testcontainers Postgres per xdist worker), contract tests against the Elixir services' Pact broker | < 15 min |
| **Merge queue** | Full suite above, re-run against the merged commit | Full suite above, re-run against the merged commit | Full suite above, re-run against the merged commit | < 15 min |
| **Nightly** | Incremental mutation testing (`mix test` + `muzak`/Mutant-style tooling on changed modules over the week), full E2E via Playwright across Chromium/Firefox/WebKit | Stryker mutation run on changed modules, full cross-browser Playwright matrix | `mutmut run` on changed modules, `atheris` fuzz targets for any parser/deserializer added that week | 1-3 hr |
| **Weekly** | Full-suite mutation run across every service, dependency audit (`mix hex.audit`) | Full-suite Stryker run, `npm audit` / Socket.dev supply-chain scan | Full-suite `mutmut`, `pip-audit`, extended `atheris` fuzz campaign (longer time budget per target) | hours, off-peak |

Path-based triggers (only run a service's tiers when its path or a shared-dependency path
changed) keep the PR-fast and PR-full tiers within budget as the monorepo grows — a Python-only
change never pays Elixir compile time. Cross-service contract tests (Pact) run in PR full for
both sides of the contract regardless of which side changed, since a producer-side change can
break a consumer that has no files touched in this diff.

> For per-stack framework specifics referenced above, see
> [stacks/elixir-exunit.md](stacks/elixir-exunit.md), [stacks/js-ts.md](stacks/js-ts.md), and
> [stacks/python-pytest.md](stacks/python-pytest.md).
> For path-based CI triggers, monorepo build graphs, and container build caching that make this
> tiering fast in practice, see **devops-engineer**.

> For the layer-allocation decisions (what's a unit vs. integration vs. contract test at all)
> that this tiering assumes, see
> [test-strategy-and-architecture.md](test-strategy-and-architecture.md).
