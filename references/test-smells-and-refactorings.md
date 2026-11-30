# Test Smells And Refactorings

The operational half of the xUnit vocabulary: every smell you will meet in a real suite, the symptom that reveals it, the root cause underneath, and the named refactoring that removes it. Read this when auditing an unfamiliar suite, when a specific test is annoying you and you want to name why, or when planning a rehabilitation pass. It assumes the terminology in [xunit-test-patterns.md](xunit-test-patterns.md) — SUT, DOC, indirect input/output, the four phases — and organizes smells into the six families indexed in SKILL.md.

## How to Read an Entry

Each smell gives: **symptom** (what you observe without reading carefully), **root cause** (the design
error), **refactoring** (the named fix), and a compact before/after. Smells are named after what you
*see*; two smells with the same symptom and different causes get separate entries because the fix
differs.

Meszaros's original split — *code smells* (visible in the source), *behavior smells* (visible when
you run), *project smells* (visible in the metrics) — is preserved here implicitly: Obscure Test,
Conditional Test Logic, and Assertion Problems are code smells; Fragile Test, Erratic Test, and Slow
Test are behavior smells.

---

## Family 1: Obscure Test

The test is technically correct and tells the reader nothing. This family is the most expensive
long-term because it degrades every future debugging session, and it is the most commonly tolerated.

### Eager Test

**Symptom.** One test method exercises the SUT several times and checks several unrelated outcomes.
Name is a summary (`test_order_lifecycle`).
**Root cause.** Test written to follow a scenario rather than to verify a requirement; often a
transcription of a manual QA script.
**Refactoring.** *Split Test* — one Test Method per requirement, sharing setup via a Creation Method.
When the sequence genuinely is the requirement, keep one test but name it after the sequence and
assert only the end state plus the transitions that matter.

```python
# Before — three failures share one name
def test_order_lifecycle():
    o = create_order(); assert o.state == "draft"
    submit(o);          assert o.state == "submitted"
    cancel(o);          assert o.state == "cancelled"

# After
def test_new_order_starts_in_draft(): ...
def test_submitting_a_draft_moves_it_to_submitted(): ...
def test_cancelling_a_submitted_order_moves_it_to_cancelled(): ...
```

### Mystery Guest

**Symptom.** The test depends on something not visible in the test: a file on disk, a seeded DB row,
an env var, a record another test created. The reader cannot tell why the expected value is `4200`.
**Root cause.** Fixture lives outside the test's text.
**Refactoring.** *Inline Resource* (bring the datum into the test) or *Introduce Creation Method* (the
test creates what it needs, visibly). If the resource is genuinely large (a 3MB PDF fixture), keep the
file but name it after the property it exercises (`invoice_with_negative_line.pdf`) and assert the
property in a Guard Assertion.

```elixir
# Before
test "computes totals" do
  assert Report.total(load_fixture("q3.csv")) == 4200
end

# After — the reason 4200 is right is on screen
test "sums line amounts across rows" do
  csv = "sku,amount\nA,1500\nB,2700\n"
  assert Report.total(csv) == 4200
end
```

### General Fixture

**Symptom.** A large `setup`/`beforeEach` builds ten objects; each test uses two. Setup grows every
time someone adds a test.
**Root cause.** Implicit Setup shared across a Testcase Class whose tests do not share fixture needs.
**Refactoring.** *Replace Implicit Setup with Delegated Setup* — move construction into named Creation
Methods each test calls, or split into Testcase Class per Fixture. This is simultaneously a Slow Test
fix, since most tests stop paying for objects they never touch.

### Irrelevant Information

**Symptom.** The test passes twelve constructor arguments; one of them matters and the reader cannot
tell which.
**Root cause.** No distinction between significant and don't-care values.
**Refactoring.** *Introduce Anonymous Creation Method* or *Test Data Builder* — defaults for
everything, explicit overrides only for what the test depends on.

```js
// Before
const u = new User("Ada", "ada@x.com", "GB", true, false, 0, null, "en");
// After — the test is about the suspended flag, and says so
const u = aUser().suspended().build();
```

### Hard-Coded Test Data

**Symptom.** Literal ids (`user_id: 42`), literal timestamps, literal foreign keys scattered through
tests. Breaks when the seed data changes; two tests silently collide on the same id.
**Root cause.** Test data invented rather than created.
**Refactoring.** *Introduce Creation Method* returning a real object; *Make Resource Unique* for
anything that must not collide (unique-value generator, sequence, or UUID per test).

### Indirect Testing

**Symptom.** The test exercises class A in order to verify a behavior that lives in class B. When B
breaks, A's tests go red.
**Root cause.** No test at B's own boundary, usually because B is hard to construct.
**Refactoring.** *Extract Testable Component* (Humble Object) plus a direct test at B. Keep one test
through A only if the *integration* is what you mean to verify.

### Test Code Duplication

**Symptom.** The same six-line setup appears in forty tests; a schema change means forty edits.
**Root cause.** No Test Utility Method layer.
**Refactoring.** *Extract Test Utility Method* / *Introduce Creation Method*. Caution: not all
duplication is a smell. Duplicating a literal expected value in each test is often *clearer* than
extracting it to a constant, because it keeps the assertion self-evident. Extract construction;
hesitate before extracting assertions.

---

## Family 2: Conditional Test Logic

Any `if`, `for`, `try`, or `case` in a test creates paths that are themselves untested. Test code has
no tests, so branching test code is unverified logic guarding your verification.

### Flexible Test

**Symptom.** The test branches on the environment: `if (env === "ci") { ... }`, or asserts different
things per platform.
**Root cause.** Environmental variation not controlled at the boundary.
**Refactoring.** *Substitute Test Double* at the varying seam, or split into per-environment tests
selected by tag. If the difference is genuinely a platform behavior, it deserves two named tests, each
skipped explicitly on the other platform — a skipped test is honest, a branch is not.

### Conditional Verification

**Symptom.** `if (result != null) { assert ... }` or a loop that asserts only when it finds a match.
The test passes when the loop finds nothing.
**Root cause.** Uncertainty about the result shape, papered over.
**Refactoring.** Assert the precondition unconditionally, then assert the outcome.

```js
// Before — green when the array is empty
for (const r of results) if (r.type === "error") expect(r.code).toBe(422);

// After
const errors = results.filter(r => r.type === "error");
expect(errors).toHaveLength(1);
expect(errors[0].code).toBe(422);
```

### Production Logic in Test

**Symptom.** The test recomputes the expected value using the same algorithm as the SUT:
`assert total == sum(l.qty * l.price for l in lines)`.
**Root cause.** The author did not want to write literals.
**Refactoring.** *Hard-code the expected value* — deliberately, with a comment explaining the
arithmetic. A test that reimplements the SUT passes when both are wrong, and is the single most common
way a suite reaches high coverage with near-zero mutation score.

```python
# Before: mirrors the bug
assert invoice.total == sum(l.qty * l.price for l in invoice.lines)
# After: 2 * 4.50 + 1 * 3.00
assert invoice.total == Decimal("12.00")
```

### Complex Teardown

**Symptom.** Teardown has conditionals, try/finally nests, or "delete if exists" logic; it sometimes
fails and leaves debris.
**Root cause.** Fixture creates resources whose existence the teardown cannot predict.
**Refactoring.** *Introduce Automated Teardown* — a per-test registry recording every resource at
creation time, destroyed by one hook — or move to Transaction Rollback so there is nothing to tear
down.

### Test Logic in Production

**Symptom.** Production code contains `if test_mode`, a `TEST_ENV` branch, or an exported hook that
exists only for tests.
**Root cause.** No seam, so one was carved into production.
**Refactoring.** *Introduce Seam* properly — dependency injection, a behaviour/protocol, a
configurable module reference. A test-mode branch means production runs code paths you never test and
tests exercise paths you never ship.

> For seam construction per stack, see [test-doubles-and-mocking.md](test-doubles-and-mocking.md).

---

## Family 3: Fragile Test

The test fails when nothing about the *behavior* changed. Fragility is what makes engineers stop
trusting the suite, which is the terminal condition for a test suite.

### Interface Sensitivity

**Symptom.** Renaming a method or adding a parameter breaks dozens of tests mechanically.
**Root cause.** Every test constructs the SUT directly against its full signature.
**Refactoring.** *Introduce Creation Method* / *Test Utility Method* so the signature is named in one
place. Applies equally to UI: a `data-cy` selector schema is the same refactoring at the DOM layer.

> For DOM-layer interface sensitivity, see [ui/selector-schema.md](ui/selector-schema.md).

### Behavior Sensitivity

**Symptom.** A legitimate behavior change (a new required field, a changed default) breaks tests that
were never about that behavior.
**Root cause.** Fixtures encode behavior details they do not care about.
**Refactoring.** *Introduce Test Data Builder* with defaults that satisfy new requirements
automatically. Tests then only break when the behavior they name changes.

### Data Sensitivity

**Symptom.** Tests break when reference data changes — a new country in the seed list, a repriced SKU.
**Root cause.** Assertions on shared, evolving data.
**Refactoring.** *Introduce Delta Assertion*, or have the test create its own data. If tests must
consult reference data, assert on a property (`assert "GB" in supported_countries`) rather than the
whole set.

### Context Sensitivity

**Symptom.** Passes locally, fails in CI; fails in a different timezone, locale, or filesystem
ordering; fails the first Monday of the month.
**Root cause.** Ambient context (clock, locale, `TZ`, `LANG`, `$HOME`, network) read directly.
**Refactoring.** *Extract Testable Component* with the context injected — a clock, a locale, a
filesystem root. Then pin CI to a hostile context (non-UTC timezone, non-English locale, randomized
file order) so the smell surfaces early instead of at month-end.

> For the full determinism treatment, see [flaky-tests-and-determinism.md](flaky-tests-and-determinism.md).

### Overspecified Software

**Symptom.** Heavy Behavior Verification: the test asserts the exact call sequence, argument-by-
argument, on collaborators. Any refactoring that preserves behavior still breaks it.
**Root cause.** Mocks used where stubs plus State Verification would do.
**Refactoring.** *Replace Mock with Stub* for indirect inputs; keep mocks only for indirect outputs
that constitute the requirement. Signal to look for: the test file changes in every refactoring PR but
never in a behavior PR.

```elixir
# Before — asserts the collaboration protocol
expect(RepoMock, :get, fn 7 -> {:ok, %User{id: 7, plan: :pro}} end)
expect(RepoMock, :touch, fn 7 -> :ok end)
assert Billing.rate(7) == 29

# After — stub the input, assert the outcome
stub(RepoMock, :get, fn 7 -> {:ok, %User{id: 7, plan: :pro}} end)
stub(RepoMock, :touch, fn _ -> :ok end)
assert Billing.rate(7) == 29
```

### Fragile Fixture

**Symptom.** Changing one shared fixture breaks tests that appear unrelated to it.
**Root cause.** A Standard/Shared Fixture that too many tests bind to too tightly.
**Refactoring.** *Split fixture into per-need Creation Methods*; migrate to Fresh Fixture.

---

## Family 4: Erratic Test

Passes and fails without the code changing. Each erratic test costs the team more than it is worth
until fixed — a suite with a 2% flake rate and 500 tests is red on most runs for no reason.

### Interacting Tests

**Symptom.** Test B passes alone, fails after A; or the suite passes serially and fails in parallel.
**Root cause.** Shared mutable state — a DB row, a global, an ETS table, a module attribute, a file, a
cached singleton.
**Refactoring.** *Introduce Fresh Fixture* + *Make Resource Unique*. Detect by running with randomized
order and by running each test file alone in CI on a nightly job.

### Unrepeatable Test

**Symptom.** Passes the first time, fails on every rerun until you reset something.
**Root cause.** The test leaves state behind (created a user with a fixed email, wrote a file).
**Refactoring.** *Introduce Automated Teardown* or Transaction Rollback; *Make Resource Unique* so a
second run does not collide.

### Test Run War

**Symptom.** Tests fail only when two people (or two CI jobs) run them simultaneously.
**Root cause.** A shared external resource — one dev database, one port, one S3 bucket, one queue.
**Refactoring.** Per-run namespacing: a database per worker, an ephemeral port, a prefix per run.
Containerized resources per job where the resource is heavy.

> For per-worker isolation and sharding mechanics, see [ci-test-orchestration.md](ci-test-orchestration.md).

### Nondeterministic Test

**Symptom.** Fails roughly 1-in-N with no pattern.
**Root cause.** Unseeded randomness, hash ordering, a race, or a real time dependency.
**Refactoring.** *Seed and log the seed*; inject the clock; replace sleeps with condition waits.
Rerunning until green is not a refactoring — it converts a known defect into an unknown one.

### Resource Leakage

**Symptom.** The suite gets slower and then dies with "too many open files", connection-pool
exhaustion, or OOM after N tests.
**Root cause.** Tests acquire resources without guaranteed release; leak is invisible until the suite
grows.
**Refactoring.** *Introduce Automated Teardown* registered at acquisition. Detect with an open-handle
or pool-count Guard Assertion in a global after-hook.

### Resource Optimism

**Symptom.** The test assumes a resource exists (a directory, a service, a fixture file) and errors
confusingly on a clean machine.
**Root cause.** No precondition check; environment built by hand once, long ago.
**Refactoring.** Create the resource in setup, or add a *Guard Assertion* that fails with a message
naming the missing resource and how to get it.

### Lonely Test

**Symptom.** A test that only passes when run alone.
**Root cause.** The inverse of Interacting Tests: it depends on the absence of state other tests
create, or on a fixture a previous test happens to leave behind.
**Refactoring.** Same as Interacting Tests — make the fixture self-sufficient. A Lonely Test that has
been quarantined "temporarily" for months should be deleted; it is asserting nothing.

### Manual Intervention

**Symptom.** The test requires a human — click a link in an email, approve an OAuth prompt, plug in a
device.
**Root cause.** No seam at an external interaction.
**Refactoring.** *Substitute Test Double* at the boundary (a local mail catcher, a stubbed IdP), and
cover the real thing in a separately-scheduled contract or smoke test.

> For contract-testing the real boundary you stubbed, see [contract-and-integration-testing.md](contract-and-integration-testing.md).

---

## Family 5: Slow Test

Runtime is a first-order quality attribute: a suite slower than the developer's patience gets run
less, which is a coverage loss you cannot see in the coverage report.

### General Fixture (runtime aspect)

**Symptom.** Every test pays for a fixture most tests do not use.
**Refactoring.** As in Family 1 — Delegated Setup, lazily built. Typical wins are large: cutting a
shared 12-object setup to 2 objects per test often halves suite runtime.

### Unnecessary Database Access

**Symptom.** Tests hit Postgres to verify pure logic — a formatter, a validator, a price calculation.
**Root cause.** The logic is reachable only through a persistence-coupled API.
**Refactoring.** *Extract Testable Component* — pull the logic into a pure function tested in memory;
leave one integration test proving the wiring.

### Asynchronous Test

**Symptom.** Tests contain `sleep(2)` to wait for a background job or an animation. Slow *and* flaky.
**Root cause.** No completion signal, so the test waits a fixed pessimistic interval.
**Refactoring.** Replace sleeps with (a) a synchronous execution mode for jobs in test (inline
adapter, `Oban.Testing`, Celery eager mode), (b) an explicit await on a completion signal, or (c) a
polling wait with a short interval and a real timeout. Ranked: (a) > (b) > (c). A bare `sleep` should
not survive code review.

```python
# Before
enqueue_report(order); time.sleep(2); assert Report.objects.count() == 1
# After — inline execution in test config
with celery_eager():
    enqueue_report(order)
assert Report.objects.count() == 1
```

### Too Many Tests

**Symptom.** Thousands of E2E tests; the pyramid is inverted. Full run measured in hours.
**Root cause.** Tests added at the highest layer because that is where they were easiest to write.
**Refactoring.** *Push tests down the pyramid* — replace N end-to-end permutations with one E2E
happy path plus N unit/component tests. Also applies within a layer: a 40-case parametrized test where
pairwise gives 8 with equivalent defect detection.

> For layer allocation, see [test-strategy-and-architecture.md](test-strategy-and-architecture.md).
> For shrinking parametrized matrices, see [combinatorial-testing-oats.md](combinatorial-testing-oats.md).

### Slow Component Usage

**Symptom.** Every test starts a browser, boots a full app, or spins a container.
**Refactoring.** *Substitute Test Double* / *Use a Fake* — an in-memory repository or SQLite instead
of the real engine — accepting that a fake trades fidelity for speed and must be backed by a small
number of real-engine tests.

---

## Family 6: Assertion Problems

### Assertion Roulette

**Symptom.** A test with many bare assertions; when it fails, the report says `Expected true, got
false` and you must open the file and count lines to learn which one.
**Root cause.** No Assertion Messages, no Expected Object, too many logical assertions in one test.
**Refactoring.** *Add Assertion Message*, *Introduce Expected Object*, or *Split Test*. Prefer the
Expected Object where the assertions all describe one value.

### Missing Assertion / Assertion-Free Test

**Symptom.** The test calls the SUT and asserts nothing, or asserts only that no exception was raised.
Contributes full line coverage and zero defect detection.
**Root cause.** Written for coverage, or the author could not find an observable outcome.
**Refactoring.** Add an assertion on the direct output or resulting state. If there is genuinely
nothing observable, that is a design finding: the SUT's effect is unreachable, so *make it
observable* (return a value, emit an event) rather than pretending the test verifies something. A
smoke test that only asserts "did not crash" is legitimate — but name it that way so nobody counts it
as verification.

### Sensitive Equality

**Symptom.** The assertion compares `to_string`/`inspect`/JSON output of an object, so cosmetic
formatting changes break it.
**Root cause.** Convenience: string comparison is easy to write.
**Refactoring.** *Introduce Expected Object* or *Custom Assertion* on the structured value. If you
genuinely want output comparison, that is an approval test — treat it with the approval discipline in
[xunit-test-patterns.md](xunit-test-patterns.md), not an ad-hoc string assert.

```js
// Before
expect(String(cart)).toBe("Cart(2 items, $12.00)");
// After
expect(cart).toMatchObject({ itemCount: 2, total: "12.00" });
```

### Redundant Assertion

**Symptom.** `assert True`, `assert x == x`, or an assertion re-checking what the previous line
already established.
**Root cause.** Defensive accretion; a debugging aid left behind.
**Refactoring.** Delete it. Redundant assertions inflate perceived rigor and add nothing.

### Over-Assertion

**Symptom.** The test asserts on twenty fields of a response, nineteen of which are irrelevant to its
name. Every unrelated change reddens it.
**Root cause.** Snapshot-style thinking applied to a targeted test.
**Refactoring.** Assert only what the test's name promises; move whole-payload checks to one dedicated
approval test.

### Test-Free Test / Vacuous Test

**Symptom.** A test that cannot fail: assertions inside an unreachable branch, an exception-expectation
that would be satisfied by a typo, `assert_raises(Exception)` around a block that raises `NameError`.
**Root cause.** Never observed failing.
**Refactoring.** *Deliberate breakage* — break the SUT and confirm the test goes red for the right
reason. Narrow exception expectations to the specific type and message.

---

## Triage: Running a Smell Pass on an Unfamiliar Suite

A smell pass should take a couple of hours on a suite of a few thousand tests, not a week. Work from
mechanical signals inward.

| Signal | How to get it | Smells it flags |
|--------|--------------|-----------------|
| Assertion-free tests | Grep test bodies with no `assert`/`expect`/`refute`/`EXPECT_` token | Missing Assertion |
| Assertions per test | Count assertion tokens per test method | 0 → Missing Assertion; >6 → Assertion Roulette or Eager Test |
| Test length distribution | Lines per test method; flag the top 5% | Eager Test, Obscure Test, General Fixture |
| Setup:assert ratio | Setup lines ÷ assertion lines, per file | >5:1 → General Fixture, Irrelevant Information |
| Conditionals in tests | Grep `if`/`for`/`try`/`case`/`switch` inside test bodies | Conditional Test Logic (whole family) |
| Sleeps | Grep `sleep`, `setTimeout`, `Process.sleep`, `wait(` with a literal | Asynchronous Test, Nondeterministic Test |
| Literal ids/dates | Grep `id: \d+`, ISO date literals, `Date(` with constants | Hard-Coded Test Data, Context Sensitivity |
| External fixture loads | Grep fixture-file readers, `File.read`, `load_fixture` | Mystery Guest |
| Mock-heavy files | Count double-creation calls per file; flag >5 doubles/test | Overspecified Software |
| Per-test runtime | Runner's slowest-N report | Slow Test family; usually 10% of tests hold 80% of runtime |
| Per-test flake rate | Rerun the suite 20× on unchanged HEAD, tally failures | Erratic Test family |
| Order sensitivity | Run with randomized seed ×5; run each file alone | Interacting Tests, Lonely Test |
| Coverage vs mutation gap | High line coverage + low mutation score on the same module | Missing Assertion, Production Logic in Test |

The last row is the highest-signal single measurement in the table: a module at 90% line coverage and
35% mutation score is telling you its tests execute code without verifying it.

> For running that measurement, see [defect-seeding-and-mutation-testing.md](defect-seeding-and-mutation-testing.md).
> For what coverage does and does not prove, see [coverage-and-adequacy.md](coverage-and-adequacy.md).

Record findings per file, with the smell name and the proposed refactoring, in
`assets/test-smell-checklist.md`; rank them into `assets/project-tracker.md`.

## Refactoring Safety: Test Code Has No Tests

Refactoring production code is safe because tests catch you. Refactoring test code has no such net —
and the failure mode is silent: the refactored test still passes, but has stopped being able to fail.
Four guards, in order of importance:

1. **Baseline the mutation score before you touch anything.** On the module the tests cover, record
   the score and the surviving-mutant list. Re-run after each refactoring pass. A drop means you
   removed detection power; an unchanged score with fewer lines is a clean win. This is the only
   guard that actually measures what you care about.
2. **Deliberate breakage — "failing for the right reason."** For each test you meaningfully change,
   break the SUT in the way that test claims to detect, confirm it goes red, and confirm the message
   names the right thing. Revert. This is cheap and catches vacuous refactorings immediately.
3. **Refactor one smell family at a time, in its own commit.** Mixing an Assertion Roulette fix with a
   fixture migration makes a mutation-score regression unattributable. One family per pass, re-measure
   between passes.
4. **Never change assertions and structure in the same commit.** Structural moves (extracting Creation
   Methods, splitting files) should be behavior-preserving for the *test*: same assertions, same
   expected values. Change what a test asserts in a separate, reviewed commit.

Two additional guards worth the cost on a large rehab:

- **Keep the old test alongside the new one for one cycle** when replacing an E2E test with lower-layer
  tests; delete the old one only after the replacements have caught something or a mutation run proves
  they cover the same mutants.
- **Diff the mutant kill sets, not just the score.** Two suites can score 70% and kill disjoint
  mutants. The score is a summary; the kill set is the evidence.

## Ordering Heuristic: What to Fix First

Rank by *risk removed ÷ effort*, not by smell severity in the abstract.

| Order | Target | Why first |
|-------|--------|-----------|
| 1 | **Erratic tests in the critical path** | Flake destroys trust in every other signal. Until the suite is believable, no other fix is legible |
| 2 | **Missing Assertion / assertion-free tests** | Pure lies in the report; deleting or fixing them is cheap and immediately corrects your adequacy picture |
| 3 | **Production Logic in Test** | Tests that mirror the SUT pass on shared bugs; high mutation-score payoff per test fixed |
| 4 | **Slow Test top 10%** | Concentrated runtime; a few fixes restore the feedback loop, which speeds every later pass |
| 5 | **Assertion Roulette on frequently-failing tests** | Cuts triage time on the tests you actually debug |
| 6 | **Mystery Guest / Obscure Test in high-churn files** | Pays off proportionally to how often the file is read |
| 7 | **Overspecified Software** | Real cost, but it is *friction*, not false signal — defer behind the above |
| 8 | **Test Code Duplication** | Lowest risk of the set; do it opportunistically as you touch files |

Two scoping rules that keep a rehab from stalling: restrict the first pass to the modules that carry
production risk (churn × incident history), and cap the pass at a fixed budget with a re-measured
mutation score at the end. A rehab without a stopping condition becomes a permanent project.

> For a full worked rehabilitation, see [worked-example-legacy-suite-rehab.md](worked-example-legacy-suite-rehab.md).

## Smell → Refactoring Lookup

| Smell | Family | Refactoring |
|-------|--------|-------------|
| Eager Test | Obscure | Split Test; Test Method per requirement |
| Mystery Guest | Obscure | Inline Resource; Introduce Creation Method |
| General Fixture | Obscure / Slow | Replace Implicit Setup with Delegated Setup; Testcase Class per Fixture |
| Irrelevant Information | Obscure | Anonymous Creation Method; Test Data Builder |
| Hard-Coded Test Data | Obscure | Introduce Creation Method; Make Resource Unique |
| Indirect Testing | Obscure | Extract Testable Component; add a direct test |
| Test Code Duplication | Obscure | Extract Test Utility Method |
| Flexible Test | Conditional | Substitute Test Double; split per environment with tags |
| Conditional Verification | Conditional | Assert precondition unconditionally, then the outcome |
| Production Logic in Test | Conditional | Hard-code the expected value |
| Complex Teardown | Conditional | Introduce Automated Teardown; Transaction Rollback |
| Test Logic in Production | Conditional | Introduce Seam (DI, behaviour/protocol) |
| Interface Sensitivity | Fragile | Introduce Creation Method; selector schema at the DOM layer |
| Behavior Sensitivity | Fragile | Introduce Test Data Builder with forgiving defaults |
| Data Sensitivity | Fragile | Delta Assertion; test creates its own data |
| Context Sensitivity | Fragile | Extract Testable Component with injected clock/locale/FS |
| Overspecified Software | Fragile | Replace Mock with Stub; State Verification |
| Fragile Fixture | Fragile | Split into per-need Creation Methods; Fresh Fixture |
| Interacting Tests | Erratic | Fresh Fixture; Make Resource Unique |
| Unrepeatable Test | Erratic | Automated Teardown; Transaction Rollback |
| Test Run War | Erratic | Per-run resource namespacing; container per job |
| Nondeterministic Test | Erratic | Seed and log; inject clock; condition waits |
| Resource Leakage | Erratic | Automated Teardown at acquisition; handle-count guard |
| Resource Optimism | Erratic | Create in setup; Guard Assertion naming the resource |
| Lonely Test | Erratic | Make fixture self-sufficient; delete if long-quarantined |
| Manual Intervention | Erratic | Substitute Test Double; separate contract test |
| Unnecessary Database Access | Slow | Extract Testable Component (pure function) |
| Asynchronous Test | Slow | Inline/eager job execution; await signal; polling wait |
| Too Many Tests | Slow | Push tests down the pyramid; pairwise reduction |
| Slow Component Usage | Slow | Substitute a Fake; back it with a few real-engine tests |
| Assertion Roulette | Assertion | Assertion Message; Expected Object; Split Test |
| Missing Assertion | Assertion | Assert output or state; make the effect observable |
| Sensitive Equality | Assertion | Expected Object; Custom Assertion; or a disciplined approval test |
| Redundant Assertion | Assertion | Delete |
| Over-Assertion | Assertion | Assert only the named promise; move the rest to one approval test |
| Test-Free / Vacuous Test | Assertion | Deliberate breakage; narrow exception expectations |

## Sources

- Gerard Meszaros, *xUnit Test Patterns: Refactoring Test Code*, Addison-Wesley, 2007 — the smell and refactoring names.
- Martin Fowler, *Eradicating Non-Determinism in Tests* — the Erratic Test family in practice.
- Michael Feathers, *Working Effectively with Legacy Code* — seams, and Extract Testable Component.
- Kaner, Bach, Pettichord, *Lessons Learned in Software Testing* — on why an untrusted suite stops being run.
