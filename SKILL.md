---
name: sdet-engineer
description: >
  Design, refactor, and audit test suites: strategy, xUnit test patterns and smells, test doubles,
  fixture frameworks, mutation testing and defect seeding, coverage adequacy, pairwise/OATS,
  property- and model-based testing, fuzzing, contract tests, web and desktop UI automation,
  usability, security, and performance testing — in Elixir, JS/TS, Python, and C/C++. Use when the
  user wants to write or review tests, asks whether their tests actually catch bugs, is fighting
  flaky tests, needs a fixture strategy, is standing up a test plan, wants an E2E suite to stop
  spending its runtime clicking through setup to reach the part under test, or must judge a ticket
  at review against its acceptance criteria and issue a QA verdict — even if they never say
  "testing." Also trigger on: test smells, mystery guest, stub vs mock, Mox, MSW, mutation score,
  Stryker, pairwise, Hypothesis, libFuzzer, cy.session, data-cy, XCUITest, MC/DC, qa gate,
  acceptance criteria, ticket review, BDD, cucumber, gherkin, feature file, step definitions,
  itinerary, fast mode, test prologue, deep link, e2e setup time, "skip the setup and jump to the
  part under test". NOT for production code review (code-auditor), CI pipeline speed
  (devops-engineer), or threat modeling (threat-modeler).
---

# SDET Engineer

Build test suites that actually catch defects — and rehabilitate the ones that don't.

## Overview

Software Development Engineer in Test at staff level. This skill treats a test suite as an
engineered artifact with a measurable job: fail when the behavior is wrong. It supplies the
vocabulary to name what is broken, the named refactorings to fix it, and the experiments —
mutation testing, defect seeding — that prove the fix worked.

It spans the full test surface: unit through E2E, web through native desktop, functional
through usability, security, and performance; and four stacks — Elixir/ExUnit, JS/TS,
Python/pytest, and C/C++ with Unity/GoogleTest.

- **Test strategy & architecture** — layer allocation, risk-based selection, contract seams, test sizing, CI tiering
- **Test code as production code** — the xUnit Test Patterns vocabulary (Meszaros), the smell catalog, and the named refactorings that remove each smell
- **Suite adequacy, measured** — coverage is a floor, not a verdict; mutation score and seeded-defect studies are how you learn whether green means anything
- **Input-space reduction** — equivalence partitioning, boundary analysis, orthogonal arrays and pairwise, property-based invariants, model-based state exploration, coverage-guided fuzzing
- **Fixtures & test data** — fixture strategy (fresh / shared / immutable) and how to *author* a fixture framework: factories, builders, object mothers, sandboxes, seeding, determinism
- **UI automation, web and native** — Cypress/Playwright architecture plus macOS, Windows, and Linux desktop harnesses driven off the accessibility tree
- **Operations** — flake taxonomy and quarantine policy, failure triage, delta debugging, test orchestration

## Core Philosophy

1. **A test's only job is to fail when the behavior is wrong.** Speed, readability, and coverage are subordinate. A test that cannot fail is a liability that burns runtime and lies in the report.
2. **Green is a hypothesis, not a result.** The suite *claims* it would catch a defect. Mutation testing and defect seeding are the experiments that test the claim. Run one before trusting a coverage number.
3. **Test code is production code with a different customer.** It is read far more than written, and its reader is a tired engineer staring at a failure at 2am. Obscure tests become outages.
4. **Reduce the input space deliberately, not accidentally.** Exhaustive is impossible, random is wasteful. Partition, bound, pair, generate, model — each is a principled answer to "which inputs, and why those."
5. **Determinism is built, not hoped for.** Time, randomness, concurrency, ordering, and external I/O are the five sources of flake. Each has a structural fix. "Retry three times" is not one of them.
6. **Fast-forward the prologue, never the subject.** Setup that merely gets you to the behavior under test may be reached by any cheap route; the interval the test actually claims to cover must be walked through the real interface, every time. See `ui/itinerary-layer.md`.

## When to Use This Skill

- **"Are our tests any good?"** — Suite audit: smell inventory, coverage adequacy, mutation score, assertion density, flake rate
- **Refactoring a legacy test suite** — Applying named xUnit refactorings to obscure, fragile, or slow tests without losing defect-detection power
- **Designing a test strategy for a new service** — Layer allocation, contract boundaries, fixture architecture, CI tiering, what to write first
- **Writing tests** — Unit, integration, contract, E2E, property-based, model-based, or fuzz harnesses in Elixir, JS/TS, Python, or C/C++
- **Fighting flaky tests** — Classifying the flake, finding the shared state or race, fixing the structure rather than adding retries
- **Fixture and test-data problems** — Slow setup, mystery guests, cross-test contamination, or building a factory/fixture framework from scratch
- **Shrinking a test matrix** — Seven boolean flags is 128 combinations; pairwise gets you to ~8 with most of the defect detection
- **Choosing between test doubles** — Whether this seam wants a stub, a fake, a spy, a mock, or no double at all
- **Debugging a failing test** — Triage taxonomy, bisection, input minimization, heisenbug isolation
- **Deciding what to run and what to fix first** — Test selection and prioritization, risk-based allocation, severity vs priority, escape analysis
- **Wiring quality gates** — Linters, type checkers, complexity and churn metrics, and ratcheting analysis onto a legacy codebase without a big-bang cleanup
- **Web UI automation** — Cypress/Playwright architecture, `data-cy` selector schemas, session reuse, network interception, anti-flake rules
- **Desktop app UI automation** — XCUITest on macOS, WinAppDriver/FlaUI/Appium on Windows, AT-SPI/dogtail on Linux, Electron and Tauri hybrids
- **Usability, accessibility, security, or performance testing** — Protocols, tooling, and how each folds into the regular suite
- **Acting as the QA gate on a ticket** — Verifying a ticket at `status=review` against its acceptance criteria by re-executing the submitter's evidence, then approving (→ done) or rejecting (→ open, reassigned) with a reproduction

> For reviewing non-test production code, see **code-auditor** (`references/code-smell-taxonomy.md`).
> For CI pipeline speed, caching, and deploy mechanics, see **devops-engineer** (`references/pipeline-tuning.md`).
> For threat modeling and offensive engagements, see **threat-modeler** (`references/stride-methodology.md`); this skill covers the testing half — abuse cases, authz matrices, fuzzing, and security checks that live in CI.
> For UX design and remediation, see **user-experience-engineer** (`references/visual-design-principles.md`); this skill *evaluates* usability rather than redesigning it.
> For deep WCAG 2.2 conformance work, see **web-accessibility** (`references/wcag-quick-reference.md`).
> For Elixir language and OTP depth beyond testing, see **elixir-engineer** (`references/concurrency-and-scalability.md`).

## The SDET Operating Model

Six activities, applied in whatever order the situation demands.

| Activity | Question it answers | Primary references |
|----------|--------------------|--------------------|
| **Assess** | Does this suite detect defects? | `coverage-and-adequacy.md`, `defect-seeding-and-mutation-testing.md`, `test-smells-and-refactorings.md`, `static-analysis-and-quality-gates.md` |
| **Design** | What to test, at which layer, with which technique? | `test-strategy-and-architecture.md`, `combinatorial-testing-oats.md`, `model-based-testing.md` |
| **Build** | How do I write this test well? | `xunit-test-patterns.md`, `test-doubles-and-mocking.md`, `fixture-management.md`, `stacks/*` |
| **Rehabilitate** | How do I fix what exists without breaking it? | `test-smells-and-refactorings.md`, `fixture-framework-design.md`, `flaky-tests-and-determinism.md` |
| **Operate** | Why is this failing, and what do we do? | `test-debugging-and-triage.md`, `test-prioritization-and-triage.md`, `flaky-tests-and-determinism.md`, `ci-test-orchestration.md` |
| **Judge** | Does this claimed-done ticket actually meet its acceptance criteria? | `qa-gate-protocol.md`, `agent-playbook.claude-code.md` (workflow 7) |

```
  ASSESS ─────────────► DESIGN ─────────────► BUILD
     ▲                     │                    │
     │                     ▼                    ▼
     └───── OPERATE ◄──── REHABILITATE ◄────────┘
            (flake, triage)   (smells, fixtures)

  Evidence loop:  baseline mutation score ──► change ──► re-measure
                  (never refactor a suite without a baseline)
```

### The Adequacy Ladder

Each rung is strictly stronger evidence than the one below. Always know which rung a claim rests on.

| Rung | Evidence | What it proves | What it misses |
|------|----------|----------------|----------------|
| 0 | Tests exist | Nothing | Everything |
| 1 | Tests pass | Code runs without crashing on these paths | Whether any assertion is meaningful |
| 2 | Line coverage | These lines executed | Executed ≠ verified — assertion-free tests score 100% |
| 3 | Branch / condition coverage | Both sides of each decision ran | Same verification gap, smaller |
| 4 | MC/DC | Each condition independently affects the outcome | Still silent on assertions |
| 5 | **Mutation score** | Injected defects were *caught* | Only defects the mutation operators model |
| 6 | **Seeded-defect study** | Realistic, human-shaped defects were caught | Cost; needs a defect corpus |
| 7 | Field escape rate | The suite catches what production actually breaks on | Lagging indicator |

Nothing below rung 5 can answer "would this suite have caught the bug." See `coverage-and-adequacy.md`
for how coverage lies and `defect-seeding-and-mutation-testing.md` for climbing to rungs 5–6.

## Technique Selection

Match the shape of the problem to the technique. Full decision matrix in `test-strategy-and-architecture.md`.

| Problem shape | Technique | Reference |
|---------------|-----------|-----------|
| Known, enumerable cases with clear expected values | Example-based tests + equivalence partitioning | `xunit-test-patterns.md` |
| Many independent config flags or parameters | Pairwise / orthogonal arrays (OATS) | `combinatorial-testing-oats.md` |
| A law or invariant holds over a large input domain | Property-based testing | `property-based-testing.md` |
| Stateful protocol, workflow, or lifecycle | Model-based / state-machine testing | `model-based-testing.md` |
| Untrusted input: parsers, decoders, serializers | Coverage-guided / structure-aware fuzzing | `fuzz-testing.md` |
| Two services that must agree on a wire format | Consumer-driven contract tests | `contract-and-integration-testing.md` |
| Complex output tedious to assert field-by-field | Approval / golden tests, with discipline | `xunit-test-patterns.md` |
| A user journey across the real web stack | E2E, sparingly, at the top of the pyramid | `ui/index.md` |
| The same long UI prologue repeated ahead of many specs | Itinerary graph with per-edge `ui`/`fast` mode | `ui/itinerary-layer.md` |
| A user journey through a native desktop app | Accessibility-tree-driven UI automation | `ui/desktop-app-ui-testing.md` |
| "Can a real person accomplish the task?" | Moderated / unmoderated usability testing | `ux-and-usability-testing.md` |
| "Can an attacker do something they shouldn't?" | Abuse cases + authz matrix + DAST in CI | `security-testing.md` |
| "Does it hold up under load?" | Load, soak, spike, stress profiles | `performance-and-load-testing.md` |

## Test Doubles — the Five Kinds

Meszaros's taxonomy, used precisely. Calling all five "mocks" is the most common source of confused test design.

| Double | Behavior | Verifies | Use when |
|--------|----------|----------|----------|
| **Dummy** | Never used; fills a parameter slot | Nothing | The SUT requires an argument it never touches |
| **Stub** | Returns canned answers to queries | Nothing — assert on state elsewhere | You need to control indirect *input* |
| **Spy** | Records calls for later inspection | After the fact, optionally | You need to observe indirect *output* without over-specifying |
| **Mock** | Pre-programmed with expectations; fails itself | During execution, strictly | The interaction *is* the behavior under test |
| **Fake** | Real working implementation, unfit for production | Nothing | You need realistic behavior cheaply — in-memory repo, SQLite |

Rule of thumb: **stub queries, mock commands, fake collaborators.** Never mock a type you do not
own — wrap it and mock the wrapper. Per-stack idioms in `test-doubles-and-mocking.md`.

## The Test Smell Catalog (Index)

Six families. Symptoms, root causes, and the named refactoring for each in `test-smells-and-refactorings.md`.

| Family | Representative smells |
|--------|----------------------|
| **Obscure Test** | Eager Test, Mystery Guest, General Fixture, Irrelevant Information, Hard-Coded Test Data, Indirect Testing |
| **Conditional Test Logic** | Flexible Test, Conditional Verification, Production Logic in Test, Complex Teardown |
| **Fragile Test** | Interface Sensitivity, Behavior Sensitivity, Data Sensitivity, Context Sensitivity, Overspecified Software |
| **Erratic Test** | Interacting Tests, Unrepeatable Test, Test Run War, Nondeterministic Test, Resource Leakage, Lonely Test |
| **Slow Test** | General Fixture, Asynchronous Test, Too Many Tests, Unnecessary Database Access |
| **Assertion Problems** | Assertion Roulette, Missing Assertion, Sensitive Equality, Redundant Assertion, Test-Free Test |

## Fixture Strategy

| Strategy | Isolation | Speed | When |
|----------|-----------|-------|------|
| **Fresh Fixture (transient)** | Perfect | Slowest setup | The default. Build per test, discard after |
| **Fresh Fixture (persistent)** | Good, needs teardown | Medium | DB rows created and rolled back per test |
| **Shared Fixture (immutable)** | Safe if genuinely immutable | Fast | Reference data no test mutates |
| **Shared Fixture (mutable)** | **None** — direct cause of Interacting Tests | Fastest | Almost never; requires ironclad discipline |
| **Lazy / on-demand** | Good | Fast in aggregate | Expensive fixtures used by a minority of tests |

Creation patterns — Inline Setup, Delegated Setup, Creation Method, Object Mother, Test Data Builder,
Automated Teardown — with tradeoffs in `fixture-management.md`. Authoring your own framework:
`fixture-framework-design.md`.

## Flake Taxonomy

Five root causes, each with a structural fix. Retries are a last-resort mitigation, always paired with a tracked defect.

| Cause | Signature | Structural fix |
|-------|-----------|----------------|
| **Time** | Fails near midnight, month-end, or DST; passes on rerun | Inject a clock; never call `now()` inside the SUT |
| **Randomness** | Fails roughly 1-in-N with no pattern | Seed it, log the seed, make the failure reproducible from that seed |
| **Concurrency** | Fails under parallel run, passes serially | Remove shared mutable state; own resources per test |
| **Order dependence** | Outcome changes with `--seed` or file order | Randomize order in CI to *surface* it, then isolate fixtures |
| **External I/O** | Fails on network hiccup or third-party latency | Stub at the boundary; contract-test the real thing separately |

Detection, quarantine policy, and flake budgets in `flaky-tests-and-determinism.md`.

## Stack & Platform Coverage

| Stack | Frameworks & tooling | Reference |
|-------|---------------------|-----------|
| **Elixir** | ExUnit, Mox, Bypass, ExMachina, Ecto SQL Sandbox, StreamData, PropEr, mutation tooling | `stacks/elixir-exunit.md` |
| **JS / TS** | Jest, Vitest, Testing Library, MSW, fast-check, Stryker, Playwright, Cypress, Pact-JS | `stacks/js-ts.md` |
| **Python** | pytest, fixtures, monkeypatch, unittest.mock, factory_boy, Hypothesis, mutmut, atheris | `stacks/python-pytest.md` |
| **C / C++** | Unity + CMock + Ceedling, GoogleTest/GoogleMock, gcov/lcov, MC/DC, libFuzzer/AFL++, sanitizers | `stacks/c-cpp-unity.md` |

| UI platform | Driver / API | Reference |
|-------------|--------------|-----------|
| **Web** | Cypress, Playwright | `ui/index.md` and the `ui/` layer files |
| **macOS** | XCUITest, Accessibility (AX) API | `ui/desktop-app-ui-testing.md` |
| **Windows** | WinAppDriver, FlaUI, Appium, UI Automation | `ui/desktop-app-ui-testing.md` |
| **Linux** | AT-SPI2, dogtail, xdotool/ydotool | `ui/desktop-app-ui-testing.md` |
| **Electron / Tauri** | Playwright Electron, WebDriver | `ui/desktop-app-ui-testing.md` |

## Quick Start Guides

### Audit an Existing Suite
1. Inventory with `assets/test-suite-audit-worksheet.md` — count, runtime, flake rate, assertion density
2. Run the smell pass against `assets/test-smell-checklist.md`
3. Measure real adequacy: coverage first, then mutation score on the highest-risk module (`defect-seeding-and-mutation-testing.md`)
4. Rank findings by *risk × cheapness of fix*; record in `assets/project-tracker.md`
5. Fix the top smells using the named refactorings in `test-smells-and-refactorings.md`
6. Re-measure mutation score on the same module to prove the rehab worked

### Design a Test Strategy for a New Service
1. Read `test-strategy-and-architecture.md`; choose a layer allocation and justify it
2. Identify contract boundaries — each gets a consumer-driven contract test (`contract-and-integration-testing.md`)
3. Design the fixture architecture *before* writing tests (`fixture-framework-design.md`)
4. Select techniques per surface using the Technique Selection table above
5. Fill `assets/test-plan-template.md`; set CI tiering per `ci-test-orchestration.md`

### Rehabilitate a Legacy Suite
1. Walk `worked-example-legacy-suite-rehab.md` end to end
2. Establish a baseline mutation score before touching anything — it is your regression guard
3. Refactor one smell family at a time, re-running the baseline after each pass

### Shrink a Combinatorial Matrix
1. Enumerate parameters and values in `assets/oats-matrix-template.md`
2. Apply equivalence partitioning to collapse value sets (`combinatorial-testing-oats.md`)
3. Generate a pairwise set; hand-add any known-interacting triples
4. Verify the reduced set's mutation score against the exhaustive set on a sample module

### Kill a Flaky Test
1. Classify against the Flake Taxonomy above
2. Reproduce deterministically — control seed, order, parallelism (`test-debugging-and-triage.md`)
3. Apply the structural fix, not a retry
4. Log it in `assets/flake-triage-log.md` and enforce the flake budget

### Stand Up a Mode-Switchable Suite
1. Build the fixture seam first — `ui/fixture-seams.md`. Without a gated `cy.task`/HTTP seam there is no `fast()` to fast-forward *to*, and the rest of this guide has nothing to stand on
2. Declare the states and edges in `assets/ui/itinerary-graph-template.md`; every edge gets **both** a `ui()` and a `fast()` implementation, and any edge that cannot honestly get a `fast()` goes in the irreducible-edge report (`ui/itinerary-layer.md`)
3. Give every state an `assert()` arrival invariant read from the app's own surface, not from the fixture data that seeded it — an unasserted arrival is how a broken `fast()` passes silently
4. Wire mode resolution: declare each spec's subject interval (those edges always run `ui`), then let call site, tags, or `ITINERARY_MODE` raise other edges — overrides only ever raise
5. *Optional* — add the Gherkin overlay (`ui/bdd-cucumber-layer.md`, `assets/ui/cypress-cucumber-starter.md`) when non-engineers read or write the specs; declarative `Given` is fast-eligible, imperative `Given` walks the UI, `When`/`Then` always do
6. Run the whole suite in all-`ui` mode nightly — that run is what keeps the `fast()` implementations honest against the `ui()` ones

Reference implementation of the runtime: `assets/ui/itinerary-runtime/` (type-checked, unit-tested,
and not yet integrated into any product repo — the fixture seam it calls must still be built).

## Reference Guide

### When to Read Each Reference

| Task | Read These |
|------|-----------|
| **Any test work — start here** | `agent-playbook.claude-code.md`, `test-strategy-and-architecture.md` |
| **Naming what is wrong with a test** | `xunit-test-patterns.md`, `test-smells-and-refactorings.md` |
| **Choosing or using a test double** | `test-doubles-and-mocking.md` |
| **Fixture problems** | `fixture-management.md`, then `fixture-framework-design.md` |
| **Proving suite quality** | `coverage-and-adequacy.md`, `defect-seeding-and-mutation-testing.md` |
| **Too many input combinations** | `combinatorial-testing-oats.md` |
| **Invariants over a large domain** | `property-based-testing.md` |
| **Stateful or protocol behavior** | `model-based-testing.md` |
| **Parsers, decoders, untrusted input** | `fuzz-testing.md` |
| **Service boundaries** | `contract-and-integration-testing.md` |
| **Web UI automation** | `ui/index.md`, then the specific layer file |
| **Designing or auditing a mode-switchable suite** | `ui/itinerary-layer.md` |
| **Gherkin/Cucumber structure and step-definition discipline** | `ui/bdd-cucumber-layer.md` |
| **Running a UI workflow as an agent** | `ui/agent-playbook-ui.claude-code.md` |
| **macOS / Windows / Linux desktop UI** | `ui/desktop-app-ui-testing.md` |
| **Screenshot and visual diffing** | `ui/visual-regression-testing.md` |
| **Usability and accessibility evaluation** | `ux-and-usability-testing.md` |
| **Abuse cases, authz, security in CI** | `security-testing.md` |
| **Load, soak, spike** | `performance-and-load-testing.md` |
| **Intermittent failures** | `flaky-tests-and-determinism.md` |
| **A specific failure to diagnose** | `test-debugging-and-triage.md` |
| **Which tests to run, and what to fix first** | `test-prioritization-and-triage.md` |
| **Linters, type checkers, complexity gates** | `static-analysis-and-quality-gates.md` |
| **Suite runtime, sharding, selection** | `ci-test-orchestration.md` |
| **Gating a ticket at review — verdict authority, state machine, comment formats** | `qa-gate-protocol.md` |
| **Stack-specific idioms** | `stacks/elixir-exunit.md`, `stacks/js-ts.md`, `stacks/python-pytest.md`, `stacks/c-cpp-unity.md` |
| **Full walkthroughs** | `worked-example-legacy-suite-rehab.md`, `worked-example-greenfield-test-design.md` |

All reference paths are relative to `references/`.

## Related Skills

- **code-auditor** — Reviews production (non-test) code for correctness, security, and smells; this skill reviews the *tests*
- **devops-engineer** — CI pipeline speed, caching, container builds, deploy gates; this skill decides *what runs* in each tier
- **threat-modeler** — STRIDE/PASTA threat modeling; this skill turns identified threats into executable abuse-case tests
- **web-accessibility** — Deep WCAG 2.2 conformance and remediation; this skill wires a11y checks into the suite
- **user-experience-engineer** — UX/UI design, design systems, prototypes; this skill evaluates whether the design works for real users
- **elixir-engineer** — Elixir and OTP depth beyond testing
- **dba-db-designer-and-tuning** — Schema and query design; relevant when test-database setup is the bottleneck
- **principal-engineer** — Production-readiness reviews that consume this skill's adequacy evidence
- **foreman** — Orchestrates the agent team and spawns the QA members that run this skill's gate; assigns their tickets and audits the gate per cycle, but never approves work itself
- **team-member** — The base fleet-member contract (cycle, tag vocabulary, ticket protocol) loaded *before* this skill when a foreman spawns a QA member
- **sdlc-engineer** — The SDLC improvement loop this skill's findings feed into as tickets
- **story-to-release** — Turns specs into acceptance criteria; this skill turns those criteria into executable regression evidence
- **site-walkthrough** — Human-driven usability walkthroughs of a live site; complements the automated evaluation here
- **react-engineer** — Implements the React-side changes this skill's identifier-coverage audits request
- **skill-evaluator** — Evaluates AI-agent skills; the same adequacy thinking applied to prompts rather than code

## Bundled Resources

### Root

- [INTRODUCTION.md](references/INTRODUCTION.md) — Consumer I/O contract for this skill (read first)

### References

**Foundation** (read first for any test work):
- [agent-playbook.claude-code.md](references/agent-playbook.claude-code.md) — Agent role definition and the seven execution workflows, including the QA verdict gate
- [test-strategy-and-architecture.md](references/test-strategy-and-architecture.md) — Layer allocation, pyramid vs trophy vs honeycomb, risk-based selection, test sizing, the full technique decision matrix
- [xunit-test-patterns.md](references/xunit-test-patterns.md) — Meszaros's pattern vocabulary condensed: four-phase test, naming, verification styles, creation and teardown patterns, approval tests
- [test-smells-and-refactorings.md](references/test-smells-and-refactorings.md) — Full smell catalog with symptoms, root causes, and the named refactoring that removes each
- [test-doubles-and-mocking.md](references/test-doubles-and-mocking.md) — Dummy/stub/spy/mock/fake taxonomy, seam design, don't-mock-what-you-don't-own, over-mocking failure modes, per-stack idioms

**Fixtures & Data**:
- [fixture-management.md](references/fixture-management.md) — Fresh/shared/immutable strategies, setup patterns, teardown, mystery-guest elimination, DB transaction sandboxing
- [fixture-framework-design.md](references/fixture-framework-design.md) — Authoring a fixture framework: factory/builder/object-mother APIs, trait systems, referential integrity, determinism, seeding, lifecycle hooks

**Adequacy & Measurement**:
- [coverage-and-adequacy.md](references/coverage-and-adequacy.md) — Line/branch/condition/MC-DC/path coverage, what each proves, how coverage lies, assertion density, target-setting, coverage theater
- [defect-seeding-and-mutation-testing.md](references/defect-seeding-and-mutation-testing.md) — Mutation operators, equivalent mutants, mutation score, incremental mutation in CI, classic defect seeding and capture-recapture estimation, per-stack tooling

- [static-analysis-and-quality-gates.md](references/static-analysis-and-quality-gates.md) — The analysis spectrum from formatters to model checking, what static analysis catches that tests cannot, types as tests, complexity × churn as a risk heuristic, ratcheting onto legacy code, false-positive credibility budget, gate design

**Technique Catalog**:
- [combinatorial-testing-oats.md](references/combinatorial-testing-oats.md) — Equivalence partitioning, boundary value analysis, orthogonal arrays, pairwise/n-wise, IPOG, constraints, when pairwise is not enough
- [property-based-testing.md](references/property-based-testing.md) — Finding invariants, generator design, shrinking, stateful properties, oracles, metamorphic testing, flake risk
- [model-based-testing.md](references/model-based-testing.md) — Building the model, FSM/EFSM, coverage criteria over models, test generation, the abstraction gap, online vs offline MBT, tooling
- [fuzz-testing.md](references/fuzz-testing.md) — Coverage-guided, structure-aware, and grammar-based fuzzing, corpus and dictionary management, sanitizers, crash triage and dedup, continuous fuzzing
- [contract-and-integration-testing.md](references/contract-and-integration-testing.md) — Integration scope, consumer-driven contracts, Pact workflows, schema compatibility, service virtualization, testcontainers

**Specialized Surfaces**:
- [ux-and-usability-testing.md](references/ux-and-usability-testing.md) — Moderated and unmoderated protocols, task success and time-on-task, SUS scoring, think-aloud, sample sizing, assistive-tech testing (VoiceOver, NVDA/JAWS, Orca), platform HIG conformance, converting findings to tickets
- [security-testing.md](references/security-testing.md) — Abuse and misuse cases, authz/permission matrix tests, injection and SSRF suites, SAST/DAST/SCA in CI, secrets scanning, supply-chain checks, pentest handoff boundary
- [performance-and-load-testing.md](references/performance-and-load-testing.md) — Load/soak/spike/stress profiles, workload modeling, latency percentiles, regression gates, benchmark hygiene

**Operations**:
- [flaky-tests-and-determinism.md](references/flaky-tests-and-determinism.md) — Flake taxonomy and detection, clock/random/concurrency/order/IO fixes, quarantine policy, flake budgets, rerun ethics
- [test-debugging-and-triage.md](references/test-debugging-and-triage.md) — Failure triage taxonomy, reproduction protocol, git bisect, delta debugging and input minimization, heisenbugs, observability inside tests
- [test-prioritization-and-triage.md](references/test-prioritization-and-triage.md) — Test minimization, selection and prioritization (and the safety limits of selection), APFD, risk-based allocation with detectability, severity vs priority, defect intake and clustering, escape analysis, metrics worth tracking
- [ci-test-orchestration.md](references/ci-test-orchestration.md) — Test tiering, sharding and parallelism, pipeline topology and gate placement, merge queues, post-deploy verification, ordering, reporting, gating policy
- [qa-gate-protocol.md](references/qa-gate-protocol.md) — The QA gate contract for foreman teams: verdict authority, the `open → in_progress → review → done` state machine, the re-execute-don't-trust evidence standard, exact approval and findings comment formats, rejection discipline, room-post conventions, and the gate's context budget

**UI Automation** (`references/ui/`):
- [agent-playbook-ui.claude-code.md](references/ui/agent-playbook-ui.claude-code.md) — UI-specific agent workflows: bootstrap-test-architecture, audit-identifier-coverage, author-flow-spec, model-itinerary-graph, and the UI flake-triage overlay on the general triage workflow
- [index.md](references/ui/index.md) — Web UI test architecture: the three-layer rule, core stances, Cypress vs Playwright selection, decision router into the layer files
- [selector-schema.md](references/ui/selector-schema.md) — The `data-cy*` attribute contract, `cyAttrs` utility, migration from class/text selectors, portal cross-linking
- [command-layer.md](references/ui/command-layer.md) — Retrying query commands vs action commands, full command implementations, design rules, selector-soup before/after
- [step-libraries.md](references/ui/step-libraries.md) — Step functions vs region objects, the blast-radius principle, why builder-chain DSLs break under retry
- [fixture-seams.md](references/ui/fixture-seams.md) — Three canonical seams (create-account, seed-entities, reset-state), the gating triple, seed-owned cleanup, backend implementation
- [jump-to-sut.md](references/ui/jump-to-sut.md) — Session reuse semantics and the mandatory validate callback, programmatic login, deep-link entry, login-time economics, OAuth stance
- [itinerary-layer.md](references/ui/itinerary-layer.md) — States and edges carrying both a `ui()` and a `fast()` implementation, the fluent plan builder, per-edge mode resolution on the `fast < ui` lattice with the subject-interval floor, arrival invariants, and the irreducible-edge report
- [bdd-cucumber-layer.md](references/ui/bdd-cucumber-layer.md) — Gherkin structure and step-definition discipline, the declarative-vs-imperative `Given` grammar that selects mode, `@ui:`/`@fast:`/`@mode:` tags, and where Cucumber earns its overhead
- [network-and-antiflake.md](references/ui/network-and-antiflake.md) — Interception discipline, retry-ability rules, the SSR hydration race and its fix, flake classification, terminal-state checkpointing
- [agentic-exploration.md](references/ui/agentic-exploration.md) — Six-stage agent loop for exploring and annotating an app, trace artifact format, guardrails
- [migration-guide.md](references/ui/migration-guide.md) — ROI-ordered sequencing from a rough suite to the target architecture, CI budget tiers, worked timeline
- [desktop-app-ui-testing.md](references/ui/desktop-app-ui-testing.md) — Native desktop automation: macOS XCUITest and the AX API, Windows UI Automation via WinAppDriver/FlaUI/Appium, Linux AT-SPI2/dogtail, Electron and Tauri, cross-platform harness design, CI on real and virtual displays
- [visual-regression-testing.md](references/ui/visual-regression-testing.md) — Screenshot diffing strategy, baseline management, masking dynamic regions, cross-platform rendering variance, when visual tests earn their keep
- [worked-example-storefront-suite.md](references/ui/worked-example-storefront-suite.md) — One flow through every UI layer end to end: audit finding, annotation PR, commands, seeds, steps, full spec with error path

**Stacks** (`references/stacks/`):
- [elixir-exunit.md](references/stacks/elixir-exunit.md) — ExUnit idioms, Mox and behaviour-driven seams, Bypass, ExMachina, Ecto SQL Sandbox and async safety, StreamData/PropEr, mutation tooling
- [js-ts.md](references/stacks/js-ts.md) — Jest vs Vitest, module-mocking hazards, Testing Library queries, MSW at the network seam, fast-check, Stryker, Playwright and Cypress
- [python-pytest.md](references/stacks/python-pytest.md) — pytest fixtures and scopes, monkeypatch vs unittest.mock, parametrize, factory_boy, Hypothesis, mutmut/cosmic-ray, atheris
- [c-cpp-unity.md](references/stacks/c-cpp-unity.md) — Unity + CMock + Ceedling, GoogleTest/GoogleMock, link-time and function-pointer seams in C, gcov/lcov, MC/DC, libFuzzer/AFL++ and sanitizers

**Worked Examples**:
- [worked-example-legacy-suite-rehab.md](references/worked-example-legacy-suite-rehab.md) — End-to-end rehabilitation of a legacy suite: audit, smell inventory, baseline mutation score, refactorings, re-measure
- [worked-example-greenfield-test-design.md](references/worked-example-greenfield-test-design.md) — Designing a full test strategy for a new service: layers, contracts, fixtures, OATS reduction, property tests, CI tiering

### Assets

- [project-tracker.md](assets/project-tracker.md) — Test-quality project tracker for audit findings and rehabilitation progress
- [test-suite-audit-worksheet.md](assets/test-suite-audit-worksheet.md) — Structured intake for auditing a suite: inventory, runtime, adequacy, flake rate
- [test-smell-checklist.md](assets/test-smell-checklist.md) — Per-file smell pass checklist mapped to named refactorings
- [test-plan-template.md](assets/test-plan-template.md) — Test strategy document: scope, layers, techniques, entry/exit criteria, risks
- [mutation-testing-report-template.md](assets/mutation-testing-report-template.md) — Mutation run report: score, survivor triage, equivalent-mutant log, action items
- [oats-matrix-template.md](assets/oats-matrix-template.md) — Parameter/value enumeration and pairwise reduction worksheet
- [fixture-inventory-template.md](assets/fixture-inventory-template.md) — Catalog of fixtures with strategy, cost, sharing, and contamination risk
- [flake-triage-log.md](assets/flake-triage-log.md) — Running log of flaky tests: classification, root cause, fix, quarantine status
- [usability-test-script.md](assets/usability-test-script.md) — Moderated usability session script with tasks, probes, and scoring sheet
- [ui/ui-test-tracker.md](assets/ui/ui-test-tracker.md) — UI test-architecture tracker: migration stage, identifier coverage, flow inventory, per-platform desktop harness status, visual-baseline health, CI budget
- [ui/cy-attrs-util.md](assets/ui/cy-attrs-util.md) — Drop-in selector-attribute utility with usage examples and the hydration-flag component
- [ui/cypress-commands-starter.md](assets/ui/cypress-commands-starter.md) — Full starter kit: commands, type declarations, support files, dual component+e2e config
- [ui/eslint-selector-rules.md](assets/ui/eslint-selector-rules.md) — Flat-config lint rules banning fragile selectors in specs, with a rollout plan
- [ui/agent-audit-prompts.md](assets/ui/agent-audit-prompts.md) — Fill-in-the-blank prompt templates for the agentic exploration stages
- [ui/itinerary-runtime/](assets/ui/itinerary-runtime/) — Complete reference implementation of the itinerary runtime (types, graph, mode resolution, runner, fluent builder, Cucumber glue) with unit tests and a README; ships as a skill asset and is not yet wired into any product repo
- [ui/itinerary-graph-template.md](assets/ui/itinerary-graph-template.md) — Blank state/edge declaration worksheet for modeling an app's itinerary graph
- [ui/cypress-cucumber-starter.md](assets/ui/cypress-cucumber-starter.md) — Cypress + cucumber-preprocessor wiring: config, feature layout, step definitions, and tag-driven mode selection
