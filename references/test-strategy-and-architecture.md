# Test Strategy And Architecture

This is the start-here reference: how to decide what gets tested, at which layer, with which technique, and how to prove the allocation was right. Read it before writing tests for a new service, before rehabilitating a suite whose shape is wrong, and whenever someone proposes a coverage number as a strategy. It covers shape models, test sizing, risk-based allocation, the full technique decision matrix, quality gates, legacy-vs-greenfield strategy, and suite economics.

## 1. Shape Models

The "shape" of a suite is the distribution of tests across layers. Every named shape is an answer to one question: **where does this system's defect density live relative to the cost of catching a defect at that layer?** There is no universally correct shape; there is a correct shape given an architecture.

### The four shapes

| Shape | Distribution | Optimizes for | Correct when |
|-------|-------------|---------------|--------------|
| **Test Pyramid** (Cohn 2009; Fowler) | Many unit, fewer integration, few E2E | Fast feedback on algorithmic correctness | Deep domain logic; behavior expressible as pure functions; many decision points per module |
| **Testing Trophy** (Dodds) | Static > integration > unit > E2E | Catching wiring and rendering defects | Thin-logic UI apps where modules are small and bugs live in composition, props, and data flow |
| **Testing Honeycomb** (Spotify) | Few unit, many integration, few E2E | Service-boundary correctness | Service meshes / microservices where a service is mostly orchestration and I/O adaptation |
| **Ice Cream Cone** (anti-pattern) | Many E2E and manual, few unit | Nothing — it is a shape you fall into | Never by design. It is the residue of testing added after the fact through the UI |

### Decision criteria, stated concretely

Ask three questions about the module or service:

1. **Where is the logic?** Count decision points (branches, guards, pattern-match clauses) per public function. High density of pure decisions ⇒ pyramid: unit tests buy enormous defect detection per second of runtime. A module with a cyclomatic complexity of 2 and four collaborators has almost nothing a unit test can find that an integration test would not.
2. **Where is the coupling?** If most defects historically arise at seams — serialization, schema drift, framework lifecycle, dependency injection wiring — push mass toward integration. That is the trophy/honeycomb argument.
3. **What is the cost of a layer's test?** Cost includes write cost, runtime, and *maintenance cost under refactoring*. A unit test coupled to internal structure has near-zero runtime cost and high maintenance cost; it can be a net loss.

```
Pyramid   : domain-heavy library, compiler, pricing engine, scheduler, parser
Trophy    : React/Next front end, thin CRUD API over an ORM, admin console
Honeycomb : API gateway, BFF, event-routing service, integration adapter
Cone      : legacy system with no seams — the shape to escape, see §10
```

**A monorepo does not have one shape.** In a polyglot monorepo the correct answer is per-package: an Elixir domain context gets a pyramid, the Next.js front end gets a trophy, the gateway service gets a honeycomb. Enforcing a single ratio repo-wide is how you get pointless unit tests in the UI package and undertested pricing logic.

### Failure modes of each shape

| Shape | Failure mode | Symptom |
|-------|--------------|---------|
| Pyramid | Unit tests bound to internals; refactoring breaks hundreds of green tests | High test-churn-to-source-churn ratio; Overspecified Software smell |
| Pyramid | Integration gap: every unit passes, the assembled system does not | Escapes concentrate in wiring/config |
| Trophy | Integration tests grow into slow half-E2E monsters with real DB + real network | p95 suite runtime creeps past the tier budget |
| Honeycomb | Every service tested against real neighbors; the suite becomes a distributed system | Cross-team flake, cannot run locally |
| Cone | Feedback measured in tens of minutes; failures are un-diagnosable | Retry culture, quarantine sprawl |

> For the smell names referenced above, see [test-smells-and-refactorings.md](test-smells-and-refactorings.md).

## 2. Test Sizing

Shape says *how many*; size says *what a test is allowed to touch*. The Google small/medium/large taxonomy is the useful one because it is defined by **resource access**, which is enforceable in CI, rather than by the fuzzy word "unit."

| Size | Process | Network | Filesystem | Database | Sleep / real clock | Target runtime | CI tier |
|------|---------|---------|-----------|----------|--------------------|----------------|---------|
| **Small** | Single process, single thread encouraged | None (loopback included) | None | None | Forbidden | < 100 ms; hard fail > 1 s | Tier 1 — pre-commit / every push |
| **Medium** | Multiple processes/threads, one machine | localhost only | Yes | Yes (local, ephemeral) | Discouraged; bounded waits only | < 1 s typical; hard fail > 60 s | Tier 2 — every PR |
| **Large** | Anything, multiple machines | Yes, external | Yes | Yes, shared | Allowed | < 15 min | Tier 3 — merge queue / nightly |

**Enforce the size, don't document it.** Sizes that are conventions decay within a quarter. Enforcement mechanisms that actually work:

- **Elixir**: `async: true` is the small/medium boundary in practice — an `async: true` test that touches a shared resource will be caught by `Ecto.Adapters.SQL.Sandbox` ownership errors. Tag sizes explicitly (`@moduletag :medium`) and drive tiers with `mix test --only`/`--exclude`.
- **JS/TS**: separate Vitest/Jest projects per size with distinct `testEnvironment` and setup files; the small project registers a global `fetch` that throws.
- **Python**: a session-scoped autouse fixture in the small suite that monkeypatches `socket.socket` to raise (`pytest-socket` does exactly this) plus a per-test timeout via `pytest-timeout`.
- **C/C++**: separate CMake test targets and labels; `ctest -L small`.

The runtime numbers matter more than the labels. A "unit test" that takes 900 ms is a medium test wearing a costume, and it will be the reason your Tier 1 gate stops being pre-commit.

> For tier construction, sharding, and selection, see [ci-test-orchestration.md](ci-test-orchestration.md).

## 3. Layer Allocation

### The governing rule

**Test at the level of the contract you are willing to keep.**

If you would not accept a bug report about a function's signature, do not write a test that fails when the signature changes. Every test is a de facto contract; a test on an internal helper freezes that helper. The corollary: the public API of a *module* — not a class, not a function — is usually the right unit. Meszaros calls the failure mode here **Overspecified Software**; Feathers frames the same idea as testing at a *seam* you intend to preserve.

Practical test: for each candidate test, answer "if I rewrite the internals but keep the observable behavior, does this test still pass?" If no, you are testing structure, and the test's maintenance cost is unbounded while its defect-detection value is capped.

### The cost-of-change argument

Let *D* = probability the test detects a real defect over its life, *W* = write cost, *R* = runtime cost × executions, *M* = maintenance cost (edits forced by refactorings that did not change behavior). A test is worth keeping when `value(D) > W + R + M`. The layers differ mainly in *M* and *R*:

| Layer | W | R | M | D per test |
|-------|---|---|---|-----------|
| Small/unit on a public module API | Low | Negligible | Low | Moderate, sharply localized |
| Small/unit on internals | Low | Negligible | **High** | Low — duplicates the above |
| Medium/integration at a seam | Medium | Moderate | Low if the seam is stable | High for wiring/serialization defects |
| Large/E2E user journey | High | High | **High** — every UI change | High for "is it wired together at all" |

This is why "add more unit tests" is not automatically an improvement, and why one E2E smoke test per critical journey outperforms twelve.

### Allocation procedure for a module

1. List the module's **public contracts** (functions/endpoints/messages other code depends on).
2. For each contract, list the **behaviors** — not the code paths, the observable behaviors including error behaviors.
3. Classify each behavior: pure decision logic, collaboration/orchestration, or I/O-shaped.
4. Assign: pure ⇒ small; orchestration ⇒ small with doubles *or* medium at the seam, choose one, not both; I/O-shaped ⇒ medium against a real local dependency.
5. Add **one** large test per user-visible journey through the module, no more.
6. Check the result against the shape you chose in §1. A mismatch means either your shape choice or your module design is wrong — usually the design.

> For choosing doubles vs. real collaborators at step 4, see [test-doubles-and-mocking.md](test-doubles-and-mocking.md).

## 4. Risk-Based Selection

Effort should track risk, not code volume. Score each component on three axes, 1–5:

- **Likelihood (L)** — churn rate, complexity, defect history, team familiarity.
- **Impact (I)** — blast radius if wrong: data loss, money, security, silent corruption > visible breakage.
- **Detectability (D)** — how likely a defect is caught *outside* the test suite (monitoring, type system, code review, loud crash). **Score D inverted: 5 = would go unnoticed in production.** A silent wrong-number defect scores 5; a 500-error scores 1.

`Risk = L × I × D`, range 1–125. Allocate by band:

| Band | Score | Allocation |
|------|-------|-----------|
| Critical | ≥ 60 | Small + medium + property/combinatorial + mutation testing to ≥ 80%; large test on the journey |
| High | 30–59 | Small + medium at seams; mutation on the core function set |
| Moderate | 12–29 | Small tests on public contracts; one medium at the seam |
| Low | < 12 | Smoke coverage only; accept escapes |

### Worked example — a small payments-adjacent service

| Component | L | I | D | Risk | Band | Allocation decided |
|-----------|---|---|---|------|------|--------------------|
| Fee/proration calculator | 4 | 5 | 5 | 100 | Critical | Property tests on the invariants (sum of splits = total; non-negative), OATS over plan × region × coupon, mutation gate 85% |
| Webhook signature verification | 2 | 5 | 4 | 40 | High | Small tests incl. tampered-payload and replay cases; abuse-case suite |
| Idempotency-key store | 3 | 5 | 4 | 60 | Critical | Model-based test of the state machine; concurrency test under parallel writes |
| Invoice PDF renderer | 3 | 2 | 2 | 12 | Moderate | Golden/approval test on one representative invoice |
| Admin list-view pagination | 3 | 1 | 1 | 3 | Low | One medium test; covered incidentally by E2E |
| Email templating | 2 | 2 | 3 | 12 | Moderate | Snapshot of rendered text; no E2E |

The value of the table is not precision — it is that it makes the *argument* explicit and reviewable. When someone asks why the PDF renderer has one test and the fee calculator has forty, the answer is a row, not a preference.

> For the techniques named in the allocation column, see [property-based-testing.md](property-based-testing.md), [combinatorial-testing-oats.md](combinatorial-testing-oats.md), [model-based-testing.md](model-based-testing.md), and [security-testing.md](security-testing.md).

## 5. What Not To Test

Five categories, and the argument for why testing them is *actively harmful* rather than merely wasteful.

| Category | Example | Why not | The exception |
|----------|---------|---------|--------------|
| **Framework behavior** | That Ecto `validate_required` rejects nil; that Next.js routes `/about` to `app/about/page.tsx` | The framework has its own suite. Your test re-asserts it and will break on framework upgrades for reasons unrelated to your code | Test *your configuration* of the framework when misconfiguration is plausible and silent |
| **Third-party libraries** | That `Decimal.add/2` is associative | Same, plus you cannot fix a failure | Characterize a library behavior you *depend on subtly* — that is a contract test on the dependency, and label it as such |
| **Generated code** | Protobuf accessors, Ecto schema field readers, OpenAPI clients | The generator is the thing under test, and it is tested upstream | Test the *generator inputs* — schema compatibility. See [contract-and-integration-testing.md](contract-and-integration-testing.md) |
| **Trivial accessors / DTO passthroughs** | `def name(%User{name: n}), do: n` | Zero decision points ⇒ zero mutants ⇒ zero detection value | None |
| **Private functions directly** | Reaching through `:erlang.apply` or `# noqa` to poke internals | Freezes internals, duplicates public-contract coverage | If a private function is complex enough to want its own tests, it wants to be a public function of another module |

**Why this actively harms, not merely wastes:**

1. **It inflates coverage without adding detection.** A suite at 90% line coverage where a third of the lines are accessors reports a floor that is not there, and coverage-based decisions downstream (gates, "we're covered here") are made on a false number.
2. **It creates refactoring drag.** Tests on internals and framework behavior fail during safe refactors and framework bumps. Engineers learn that red does not mean broken; that lesson generalizes to the tests that *do* matter. This is the single most expensive failure mode in a legacy suite.
3. **It consumes the runtime budget** that Tier 1 needs to stay pre-commit (§11).
4. **Mutation testing exposes it immediately** — these tests kill no mutants. If a module's mutation score is far below its line coverage, this category is usually why.

> For measuring the gap between coverage and detection, see [coverage-and-adequacy.md](coverage-and-adequacy.md) and [defect-seeding-and-mutation-testing.md](defect-seeding-and-mutation-testing.md).

## 6. The Technique Decision Matrix

Expansion of the Technique Selection table in SKILL.md. Cost columns are relative (L/M/H) for a team already fluent in the technique; add one level for the first application.

| Problem shape | Technique | Cost to write | Cost to maintain | Catches | Misses |
|---------------|-----------|---------------|------------------|---------|--------|
| Enumerable cases, known expected values | Example-based + equivalence partitioning | L | L | Wrong constants, wrong branch selection, missing case handling | Anything outside the chosen partitions; interaction defects |
| Values with edges (ranges, sizes, dates) | Boundary value analysis | L | L | Off-by-one, inclusive/exclusive errors, overflow at limits | Mid-range logic errors |
| Many independent flags/parameters | Pairwise / OATS | M | M — the model drifts from the code | Defects triggered by any *pair* of settings (empirically the majority) | 3-way+ interactions unless seeded manually |
| A law or invariant over a large domain | Property-based | M–H (finding the property is the work) | M | Unhandled inputs, invariant violations, shrink-minimized edge cases | Wrong-but-invariant-preserving behavior; anything the generator cannot reach |
| Stateful protocol / lifecycle | Model-based (FSM/EFSM) | H | H — model must track the code | Illegal transitions, state leakage, ordering defects | Defects inside a state's computation; abstraction-gap blind spots |
| Untrusted binary/text input | Coverage-guided fuzzing | M (harness) | L once running | Memory safety, panics, hangs, parser confusion | Logic errors with no crash oracle, unless assertions/differential oracle added |
| Two services agreeing on a wire format | Consumer-driven contract | M | M — needs broker discipline | Schema drift, breaking field changes, missing-provider states | Semantic mismatch where both sides satisfy the schema |
| Complex output, tedious to assert | Approval / golden | L | H if outputs are volatile | Wholesale regressions in rendered output | Nothing specific — a diff tells you *that* it changed, not *what is wrong* |
| Behavior that must not regress in a legacy module | Characterization tests | L–M | M | Unintended behavior change during refactor | Existing bugs — they get pinned in as "correct" |
| Real user journey through the stack | E2E | H | H | Wiring, config, deployment-shaped defects | Everything below the journey; poor localization of the cause |
| Cross-cutting perf regressions | Benchmark + regression gate | M | M — noisy environments | Algorithmic regressions, N+1 growth | Anything under the noise floor of your CI runners |
| "Can an attacker do X?" | Abuse cases + authz matrix | M | L | Missing authorization checks, IDOR, privilege escalation | Novel attack classes not in the matrix |
| "Can a person do this?" | Usability testing | H | N/A | Comprehension and workflow failures no automated test can express | Functional correctness |

**Selection heuristics that resolve ties:**

- If the expected value is easy to state and the input set is small ⇒ example-based. Do not reach for properties to look sophisticated.
- If you cannot state the expected output but *can* state a relationship between outputs ⇒ metamorphic/property.
- If the parameter count exceeds ~5 booleans (32 combinations) ⇒ pairwise.
- If defects historically appear as crashes on malformed input ⇒ fuzz before adding more examples.
- Never run two techniques over the same behavior "for safety." Pick the strongest one; the second is duplicated maintenance with no additional detection.

## 7. Test Architecture For A System

Strategy chooses techniques; architecture decides where tests *attach*.

### Contract boundaries and seams

A **seam** (Feathers) is a place where behavior can be changed without editing at that place. Seams are where doubles go and where integration tests attach. Enumerate them explicitly:

| Seam type | Example | Test attaches as |
|-----------|---------|------------------|
| Process boundary | HTTP client to a partner API | Contract test + stub at the boundary for everything else |
| Persistence boundary | Repository / Ecto context | Medium test against a real local DB; fake for small tests |
| Time / randomness | Clock and RNG injection | Deterministic substitute, always |
| Message boundary | Queue publish/consume | Contract on the message schema; fake broker in medium tests |
| UI ↔ backend | The app's own API from the browser | Interception at the network layer; seeded state via a fixture endpoint |
| Configuration | Feature flags, env | Explicit test overrides; never read ambient env in a test |

### The one-integration-test-per-seam principle

For each seam, write **exactly one** medium test that exercises the real thing end-to-end through that seam — the real HTTP call to a local stub server, the real SQL, the real serializer. Every other test through that seam uses a double. This gives you the property that matters: **if the double diverges from reality, at least one test fails.** N integration tests per seam buy nothing beyond the first except runtime; zero means your doubles can drift silently, which is the classic mock-everything failure where every test is green and the deployment is broken.

Where the seam crosses a team or repo boundary, upgrade that single test to a consumer-driven contract so the *provider's* CI is what fails when it drifts.

### Fixture architecture and layer allocation constrain each other

These two decisions cannot be made independently:

- Choosing a **fresh-per-test persistent fixture** (DB rows in a rolled-back transaction) permits many medium tests to run `async` — which is what makes a honeycomb/trophy shape affordable. Choosing a **shared mutable fixture** forces serial execution and caps how many medium tests you can afford, pushing you back toward a pyramid whether or not that fits the system.
- Conversely, if the shape you need is integration-heavy, the fixture layer is the load-bearing component and must be designed *first*: factories with referential integrity, deterministic IDs, and one canonical seeding path. Retrofitting that onto 400 existing tests is the most expensive rehab there is.
- A shared **Object Mother** used by both small and medium tests is a General Fixture in waiting: it accretes fields until every test drags the whole graph. Prefer per-test builders over a shared mother once the mother exceeds ~3 variants.

> For the strategies and their tradeoffs, see [fixture-management.md](fixture-management.md); for building the framework, see [fixture-framework-design.md](fixture-framework-design.md).

## 8. Entry/Exit Criteria And Quality Gates

Gates differ by what they protect. Conflating them is why merge gates get slow and release gates get skipped.

| Gate | Protects | Must require | Must NOT require |
|------|----------|-------------|------------------|
| **Pre-commit / local** | Developer flow | Small tests for touched packages, lint, format. Budget: < 60 s | Anything needing network or a DB |
| **Merge gate (PR)** | Trunk health | All small + medium tests for affected packages; coverage ratchet; no new smells of the Erratic family; contract tests for changed providers. Budget: < 10 min p95 | Full E2E matrix, load tests, cross-browser, nightly fuzz |
| **Merge queue / post-merge** | Integration health | Full medium suite repo-wide, key E2E journeys, incremental mutation on the diff | Soak tests |
| **Release gate** | Users | Full E2E on release candidate, performance regression check against baseline, security scans (SCA/DAST), migration rehearsal, rollback verified | Exhaustive unit reruns already green in the merge gate |

**Entry criteria** for a testing phase are worth stating only where they are actually enforceable: the build is green, the environment is seeded and reachable, feature flags are in known states, and test data is deterministic. Unenforceable entry criteria ("requirements are complete") belong in a process document, not a gate.

### Coverage gates: ratchet, not threshold

An absolute threshold (`fail under 80%`) has three defects: it is arbitrary, it is gameable with assertion-free tests, and once the repo sits at 81% it exerts no pressure at all while blocking legitimate work that dips to 79.6%.

A **ratchet** — the number may never decrease from the recorded baseline — fixes all three:

```
baseline = stored coverage from the last green build on the trunk
gate     = new_coverage >= baseline - epsilon        # epsilon ~0.1% for measurement noise
on pass  = write new baseline if new_coverage > baseline
```

Refinements that make a ratchet usable:

- **Ratchet on the diff, not the repo.** "Lines added by this PR must be ≥ N% covered" (`diff-cover`, or the equivalent built into most coverage services) localizes the pressure and gives a clear owner.
- **Allow explicit, reviewed decreases.** A deliberate deletion of low-value tests (§11) should be able to lower the baseline with a justification in the PR body — otherwise the ratchet makes deleting bad tests impossible, which is the opposite of the goal.
- **Ratchet mutation score too, on the critical-band modules only.** It is the gate that actually resists gaming.

> For what each coverage criterion does and does not prove, see [coverage-and-adequacy.md](coverage-and-adequacy.md).

## 9. Greenfield Strategy

Order matters; the fixture layer and the seams are the parts that are expensive to change later.

1. **Enumerate seams first** (§7) — before writing a test, before choosing a framework. The seam list *is* the integration test list.
2. **Design the fixture layer second.** One canonical factory path, deterministic IDs, a single reset primitive. Everything downstream depends on it.
3. **Write the first test at the highest-value contract**, usually the domain core, not the HTTP handler.
4. **Add the one-per-seam integration tests** as each seam is built, not at the end.
5. **Add a single E2E smoke** through the primary journey once there is a deployable artifact; keep it under a minute.
6. **Turn on the ratchet and mutation testing on the critical band before the second sprint**, while the module count is small enough that fixing a low mutation score is a day, not a quarter.
7. **Set the runtime budget explicitly** (§11) at the same time as the CI config. A budget added after the suite is slow is never enforced.

> For a full walkthrough, see [worked-example-greenfield-test-design.md](worked-example-greenfield-test-design.md).

## 10. Legacy Strategy

Greenfield rules do not apply; the constraint is that you cannot get the code under test without changing it, and you cannot safely change it without tests. Feathers's resolution is **characterization tests**: pin the current behavior, whatever it is, and only then refactor.

### Procedure

1. **Pick the change point**, then find the nearest seam. If there is none, introduce the *minimum* seam — a parameterized constructor, an injected function reference, a link-time substitution in C. Prefer changes the compiler/type checker verifies.
2. **Write characterization tests at that seam.** Do not reason about what the code *should* do. Call it, observe the output, and assert the observed value. Where the output is large, use an approval test to capture it wholesale.
3. **Accept that bugs get pinned.** A characterization test asserting today's wrong behavior is correct as an artifact: it protects you during refactoring. Mark them (`@tag :characterization`) so they are visibly distinct from specification tests, and file a ticket for each suspected wrong behavior rather than fixing it in the same change.
4. **Refactor under the pin.** Behavior-preserving changes only; the characterization suite is the oracle.
5. **Convert to specification tests** once the intended behavior is known: replace observed values with derived expectations and delete the pinned wrong ones, one at a time, each with the behavior fix.
6. **Only now add new behavior.**

### Legacy-specific tactics

| Obstacle | Tactic |
|----------|--------|
| Constructor does I/O | Extract and override — subclass/wrap for test, or inject the dependency |
| Global singleton state | Introduce an explicit reset in test setup before attempting the real fix |
| No seam in C | Link seam: compile the test target against a stub translation unit; or function-pointer indirection |
| Huge untested surface, limited time | Cover only the *change point's* blast radius. Repo-wide characterization is a project, not a step |
| Suite exists but is worthless | Do not delete it wholesale — baseline its mutation score first, so you can prove the replacement is better |

> For the end-to-end version of this, see [worked-example-legacy-suite-rehab.md](worked-example-legacy-suite-rehab.md).

## 11. Test Suite Economics

### The runtime budget

Set it as a hard number per tier and treat overruns as defects with owners:

| Tier | Budget (p95) | Overrun response |
|------|-------------|------------------|
| Tier 1 small | 60 s total | Find the slowest 1% — they are almost always mis-sized tests (§2) |
| Tier 2 medium per PR | 10 min | Shard, then apply test impact analysis, then question the fixture layer |
| Tier 3 full/E2E | 30 min | Cut E2E count first; E2E count grows by accretion and is rarely justified per test |

A suite that exceeds its budget is not "thorough"; it is a suite whose feedback loop has been traded away, and the observable consequence is that people stop running it locally and start merging on hope.

### Cost per test over its lifetime

`lifetime cost ≈ W + (R × runs) + M`, where `runs` is enormous — a test in Tier 2 in an active repo runs tens of thousands of times a year. Two consequences engineers routinely underestimate:

- **200 ms × 50 PRs/day × 250 days = ~42 minutes of CI per year, per test.** Multiply by 3,000 tests and the fixture layer's efficiency is a budget line, not a detail.
- **M dominates for E2E and internals-coupled unit tests.** A test edited on average once per quarter for non-behavioral reasons costs more engineer-hours over three years than it cost to write, forever.

### When deleting a test is the correct move

Deletion is a legitimate, under-used refactoring. Three defensible cases, each with the evidence required:

| Case | Evidence to produce |
|------|--------------------|
| **Redundant** | The test kills no mutants that other tests do not also kill. Evidence: run mutation testing with the test excluded; the score is unchanged |
| **Low mutation value** | The test kills zero mutants at all (assertion-free, trivial accessor, framework re-assertion). Evidence: per-test mutant-kill attribution, or the coverage-vs-mutation gap for the module |
| **Permanently flaky and unfixable** | It has been quarantined past the budget window with a root cause that is environmental and out of scope. Evidence: flake-rate history, triage log entry, and a replacement test or an accepted-risk sign-off |

Weak reasons that are not evidence: "it's slow" (fix or re-tier it), "it fails a lot" (it may be finding real defects), "nobody understands it" (that is an Obscure Test — refactor it; see [test-smells-and-refactorings.md](test-smells-and-refactorings.md)).

**Justify deletion the same way you justify a refactor: with a before/after measurement.** Record the module's mutation score before and after removal in the PR. If the score is unchanged and the runtime dropped, the deletion is proven. If the score dropped, you deleted a test that was doing work.

> For obtaining per-test kill attribution and running mutation incrementally, see [defect-seeding-and-mutation-testing.md](defect-seeding-and-mutation-testing.md). For quarantine policy and flake budgets, see [flaky-tests-and-determinism.md](flaky-tests-and-determinism.md).

## 12. Strategy In 10 Questions

Run this against any codebase. Each question has a right *kind* of answer; "I don't know" is a finding.

1. **What shape is the suite, and what shape should it be?** (§1) — Count tests per size class; compare against where the logic actually lives.
2. **Are test sizes enforced or merely labeled?** (§2) — Can a "unit" test open a socket right now? Try it.
3. **What is the p95 runtime of each tier, and what is the budget?** (§11) — If there is no budget, that is the answer.
4. **Which contracts are tests bound to?** (§3) — Sample ten tests: how many break under a pure internal refactor?
5. **Where are the seams, and does each have exactly one integration test?** (§7) — Missing ⇒ silent double drift. Many ⇒ runtime waste.
6. **What is the mutation score on the highest-risk module?** (Adequacy ladder rung 5) — Not the coverage number. If nobody has measured it, no claim about suite quality is supported.
7. **What does the merge gate actually require, and what does it let through?** (§8) — Read the CI config, not the wiki.
8. **Is the coverage gate a ratchet or a threshold, and is it gameable?** (§8)
9. **What is the flake rate, how many tests are quarantined, and how long have they been there?** (§11) — A quarantine with no expiry is a deletion that nobody signed.
10. **What was the last production escape, and which layer should have caught it?** (Ladder rung 7) — This is the only question grounded in reality rather than in the suite's opinion of itself. Three consecutive escapes at the same layer is a strategy defect, not a test defect.

Record answers in [../assets/test-suite-audit-worksheet.md](../assets/test-suite-audit-worksheet.md) and convert findings to tracked items in [../assets/project-tracker.md](../assets/project-tracker.md).

## Sources

- Gerard Meszaros, *xUnit Test Patterns: Refactoring Test Code* (Addison-Wesley, 2007) — pattern and smell vocabulary; Fowler is the series editor, Meszaros the author.
- Michael Feathers, *Working Effectively with Legacy Code* (2004) — seams, characterization tests.
- Martin Fowler, "TestPyramid," "Mocks Aren't Stubs," "Eradicating Non-Determinism in Tests."
- Mike Cohn, *Succeeding with Agile* (2009) — origin of the test pyramid.
- Kent C. Dodds, "The Testing Trophy and Testing Classifications."
- *Software Engineering at Google* (Winters, Manshreck, Wright, 2020), ch. 11 — the small/medium/large size taxonomy.
- Kaner, Bach, Pettichord, *Lessons Learned in Software Testing* (2001) — risk-based selection.
- Boris Beizer, *Software Testing Techniques*, 2nd ed. — equivalence partitioning and boundary analysis.
- NIST SP 800-142, *Practical Combinatorial Testing* — interaction-fault distribution underlying the pairwise claim.
