# xUnit Test Patterns

This file condenses Gerard Meszaros's *xUnit Test Patterns: Refactoring Test Code* (2007, Martin Fowler Signature Series — Meszaros is the author, Fowler the series editor) into a working vocabulary. Read it before writing a test you intend to keep, before naming a problem in someone else's test, and before any of the other references in this skill — every sibling file borrows this terminology and assumes you can distinguish an indirect input from an indirect output. It covers structure, naming, verification styles, organization, creation, teardown, and the two escape hatches (approval tests, Humble Object) that make otherwise-untestable code testable.

## Core Terminology

Define these once; the rest of the skill uses them without re-explaining.

| Term | Definition | Common confusion |
|------|-----------|-----------------|
| **SUT** (System Under Test) | The unit of behavior this test exists to verify. May be a function, a module, a process, or a whole service — the layer is a choice, not a given. | "The class the test file is named after" — often wrong; the named class may be a collaborator |
| **DOC** (Depended-On Component) | Anything the SUT talks to that is not the SUT: a repo, an HTTP client, a clock, another process | Replacing every DOC with a double is over-mocking, not isolation |
| **Direct input** | Values the test passes to the SUT through its public API (args, messages, request bodies) | — |
| **Direct output** | Values the SUT returns through its public API (return value, response, raised error) | — |
| **Indirect input** | Values the SUT receives *from a DOC* — a DB row, an HTTP response, `System.monotonic_time/0` | Controlled with **stubs**. Stubbing is an input-shaping act |
| **Indirect output** | Effects the SUT causes *through a DOC* — a row written, an email sent, a message published | Observed with **spies** or asserted with **mocks**. Never assert an indirect output you could have asserted as state |
| **Test fixture** | Everything that must exist for the test to run: SUT instance, DOC configuration, seeded data, environment | "Fixture" in pytest means the *mechanism*; in Meszaros it means the *state*. Both usages appear in this skill; context disambiguates |
| **Fixture setup** | The code that builds the fixture | — |
| **Test double** | Any stand-in for a real DOC (dummy, stub, spy, mock, fake) | Calling all five "mocks" destroys design conversations |

> For the full double taxonomy, seam design, and per-stack idioms, see [test-doubles-and-mocking.md](test-doubles-and-mocking.md).

The critical asymmetry: **indirect inputs are controlled, indirect outputs are verified.** A test that
verifies an indirect input (asserting the stub was called) is testing its own setup. A test that
controls an indirect output (writing to the DB then reading it back through the same layer) is not
testing anything the SUT did.

## The Four-Phase Test

Every test has four phases, in this order:

| Phase | Job | Failure here means |
|-------|-----|-------------------|
| **Setup** | Build the fixture: SUT + DOCs + data | Environmental problem, not a defect. Should error, not fail |
| **Exercise** | Invoke the SUT — normally **one** call | If this raises unexpectedly, you have found a defect |
| **Verify** | Assert the outcome | Behavior is wrong. The report should say *what* was wrong |
| **Teardown** | Return the world to its prior state | Leakage into subsequent tests; the next failure is not yours |

The phases must be **visually distinct**. A reader scanning a failure at 2am should locate the
exercise line in under a second. Blank lines are sufficient; comments are acceptable in a suite that
adopts them uniformly; interleaving is not.

```elixir
test "publishing an article notifies its subscribers" do
  author     = insert(:author)
  subscriber = insert(:subscriber, author: author)
  article    = insert(:article, author: author, state: :draft)

  {:ok, published} = Editorial.publish(article)

  assert published.state == :published
  assert_receive {:notified, ^subscriber.id}
end
```

Failure modes of the four-phase structure:

- **Multiple exercise calls.** Two calls to the SUT means two tests hiding in one. When it fails you
  do not know which call broke. Exception: a deliberate sequence *is* the behavior (a state machine
  transition) — then name the test after the sequence, not the last call.
- **Verification inside setup.** A `Guard Assertion` (below) is legitimate; an outcome assertion in
  setup is a test smuggled into a helper.
- **Setup that exercises.** `insert(:article)` that internally calls `Editorial.create/1` makes the
  production path part of the fixture. When `create/1` breaks, twelve unrelated tests error.
- **Implicit teardown that doesn't run on failure.** Teardown after the assertions is skipped when the
  assertion raises. Register teardown at acquisition time (`on_exit`, `addfinalizer`, `defer`, RAII).

## Test Naming

A test name is the failure message you get for free. When CI prints one red line, that line must be
enough to decide whether to roll back.

**Test Method per requirement.** One test method per behavior you promise, not per public function.
`Money.add/2` may deserve six tests; `Money.currency/1` may deserve zero if it is covered
incidentally and has no branch.

Naming schemas that survive, in rough order of preference:

| Schema | Example | Best for |
|--------|---------|----------|
| `<action> <condition> <expected outcome>` | `"publish/1 on an already-published article returns :already_published"` | Elixir/Python where names are free-form strings |
| `method_state_expectation` | `withdraw_insufficientFunds_throwsOverdraft` | Java/C#/C where identifiers are the name |
| Nested describe/context | `describe("withdraw") > context("insufficient funds") > it("throws Overdraft")` | JS/TS, RSpec-style |

Rules that matter more than the schema:

1. **Name the condition, not the input value.** `"with a negative amount"` outlives
   `"with -5"`; when the boundary moves to -0.01 the name is still true.
2. **Never name a test after the implementation.** `"uses the cache"` breaks when caching moves.
   `"returns the same result on a second call"` does not.
3. **Ban `test1`, `works`, `happy path`, and the bare function name.** These force the reader into the
   body to learn what broke.
4. **The name must be falsifiable.** If you cannot imagine the code change that makes this name a lie,
   the test asserts nothing.

A good failure message reads: *what was expected, what was actually observed, and enough identifying
context to locate the case* — without opening the file.

```
1) test publish/1 on an already-published article returns :already_published
   Expected: {:error, :already_published}
   Actual:   {:ok, %Article{id: 8812, state: :published}}
```

Bad, and extremely common: `Expected true, got false`. That is an **Assertion Roulette** generator —
the test told you nothing beyond its own name.

## Verification Styles

### State Verification vs Behavior Verification

| | State Verification | Behavior Verification |
|--|-------------------|----------------------|
| Asserts on | Direct output, or SUT/DOC state after the call | Calls the SUT made on its DOCs |
| Coupling | To the observable result | To the collaboration protocol |
| Breaks when | Behavior changes | *Design* changes, even if behavior is identical |
| Reach for it | Always, by default | Only when the interaction *is* the requirement |

Behavior verification is correct for: sending an email, publishing to a queue, charging a card,
writing an audit log — outcomes with no readable state inside the test's reach. It is wrong for
anything you could have observed as a value.

The classic failure: mocking a repository's `get/1` *and* asserting it was called. The stub already
supplied the indirect input; asserting the call adds an Overspecified Software coupling and zero
defect-detection power. A defect that returns the wrong record still passes.

> For the design conversation behind this split (Fowler, *Mocks Aren't Stubs*), see [test-doubles-and-mocking.md](test-doubles-and-mocking.md).

## Custom Assertions and the Verification Pattern Family

Custom assertions exist to collapse a multi-assert verification into one named, domain-meaningful
check. `assert_valid_invoice(invoice)` replaces nine field assertions, and the name becomes the
specification: the test now reads as a claim about invoices rather than a list of comparisons. Two
secondary benefits follow — the failure message can be written once and made excellent, and a
change to what "valid invoice" means is one edit instead of forty.

Readers routinely conflate five distinct patterns here. They differ by *what they encapsulate*.

| Pattern | Encapsulates | Shape | Reach for it when |
|---------|-------------|-------|-------------------|
| **Custom Assertion** | One reusable non-trivial check | `assert_x(actual, expected?)` — raises | The same domain check recurs across tests |
| **Verification Method** | The entire Verify phase of one test *type* | `verify_checkout_succeeded(sut, order)` | Many tests share a whole outcome shape, not just one check |
| **Expected Object** | The expected value itself | `assert actual == expected_value` | A test asserts several fields of one returned value |
| **Delta Assertion** | The *change* between before and after | `assert after == before + 1` | The absolute baseline is shared or not yours |
| **Guard Assertion** | A precondition, before Exercise | `assert fixture_is_sane, "guard: ..."` | A confusing downstream failure keeps recurring |

### Expected Object

Build the whole expected value and compare once, instead of field-by-field.

```python
def test_parses_order_line():
    line = parse_line("SKU-9 x3 @ 4.50")

    assert line == OrderLine(sku="SKU-9", qty=3, unit_price=Decimal("4.50"))
```

This single move eliminates most Assertion Roulette in a typical suite: five bare field assertions
become one comparison whose failure prints a structural diff naming exactly the field that differed.
It also removes the ordering artifact where the test stops at the first wrong field and hides the
other four.

Requires value equality that ignores irrelevant fields (ids, timestamps). Normalize before comparing,
or drop to a Custom Assertion. Do not weaken `__eq__` (or `Kernel.==` semantics, or `equals()`) on the
production type to make tests convenient — that is production logic bent for the test.

### Verification Method

Extract the *whole* Verify phase into a named method when many tests verify the same shape of
outcome. Distinct from Custom Assertion by scope: a Custom Assertion is one check reusable anywhere;
a Verification Method is the complete verification for a family of tests, usually taking the SUT plus
the expectations.

```elixir
defp assert_checkout_succeeded(conn, order) do
  assert json_response(conn, 201)["orderId"] =~ ~r/^ord_/
  assert Repo.get_by!(Order, id: order.id).state == :paid
  assert_receive {:email_sent, :receipt, ^order.id}
end
```

Failure mode: a Verification Method that grows conditionals to serve slightly-different tests has
become Conditional Test Logic in a helper. Split it before adding the second `if`.

### Delta Assertion

Assert on the change, not the absolute value. Immune to shared-fixture drift and to other tests
adding rows.

```python
def test_refund_creates_one_ledger_entry(ledger):
    before = ledger.count()

    refund(order_id="ord_1", amount=500)

    assert ledger.count() == before + 1
```

Use when the baseline is shared or not under your control. Do not use it as a substitute for
isolation — a Delta Assertion over a mutable Shared Fixture masks Interacting Tests rather than
fixing them, and it is strictly weaker evidence than an absolute assertion (it cannot tell you the
*right* row was created).

> For fixture isolation strategy, see [fixture-management.md](fixture-management.md).

### Guard Assertion

A check placed *before* the exercise phase that fails fast if the fixture is not what the test
assumes. It converts a confusing downstream failure into a clear setup failure.

```elixir
test "archiving removes the article from the feed" do
  article = insert(:article, state: :published)
  assert article.id in feed_ids(), "guard: article must start in the feed"

  Editorial.archive(article)

  refute article.id in feed_ids()
end
```

Cost: a guard assertion is a second reason the test can go red. Keep it to fixture preconditions the
test genuinely depends on — never use it to re-assert something a previous test covered.

### Writing a Good Custom Assertion

Five requirements. All five are load-bearing.

| Requirement | Mechanism | Consequence of skipping |
|-------------|-----------|------------------------|
| **Fails, never returns a boolean** | Raise the framework's assertion error | `assert is_valid(x)` prints `false` and nothing else |
| **Reports the caller's line** | Language-specific (below) | Every failure points at the helper, so the report never says which test broke |
| **Names the specific field that differed** | Per-field message or structural diff | Reader must open the helper to learn what "invalid" meant |
| **Never swallows actual/expected** | Include both values verbatim in the message | Debugging requires re-running with a debugger attached |
| **Contains no conditional logic** | Straight-line checks only | The helper has untested branches guarding your verification |

Line-number preservation differs per stack:

| Stack | Mechanism |
|-------|-----------|
| Elixir / ExUnit | Write the assertion as a macro so `assert` expands at the call site; a plain function reports the helper's line for its own `assert`s, but ExUnit's stacktrace still surfaces the calling test |
| Python / pytest | Set `__tracebackhide__ = True` as the first statement in the helper |
| Jest / Vitest | Register via `expect.extend`, or trim frames with `Error.captureStackTrace(err, myAssertion)` |
| GoogleTest | Return `::testing::AssertionResult` from a predicate, or wrap call sites in `SCOPED_TRACE` to add context to nested failures |
| Unity (C) | Assertions are macros that capture `__LINE__`; keep helpers as macros, not functions, or the line reported is the helper's |

```js
// Jest: a custom matcher that names the offending field and keeps the caller frame
expect.extend({
  toBeValidCheckout(res) {
    if (res.status !== 201)
      return { pass: false, message: () => `checkout status: expected 201, got ${res.status}` };
    if (!/^ord_[0-9a-f]{16}$/.test(res.body.orderId))
      return { pass: false, message: () => `orderId: expected /^ord_[0-9a-f]{16}$/, got ${res.body.orderId}` };
    return { pass: true, message: () => 'expected checkout to be invalid' };
  },
});
```

Note the `pass: true` message: matchers must also explain the *negated* failure (`.not.toBeValidCheckout`),
or `.not` failures print nothing useful.

### Tested Custom Assertions

**A custom assertion is production code living inside the test suite, and it is the one piece of test
infrastructure whose failure is silent.** A broken assertion that always passes turns every test
using it green forever — permanently, invisibly, and usually across the highest-value tests in the
suite, since those are the ones worth a helper. Nothing else in the suite fails this way: a broken
factory errors, a broken fixture errors, a broken assertion just stops objecting.

So custom assertions get their own tests. Four of them, per assertion:

1. **Passes on a known-good value.** Cheap, and catches the helper that is broken in the loud
   direction.
2. **Fails on each way the value can be wrong — one test per condition the helper checks.** This is
   the part people skip, and it is the entire point. An assertion checking nine fields needs nine
   negative tests. If that seems like a lot, it is exactly as much as the nine assertions you deleted.
3. **The failure message names the offending field.** Assert on the message text, not just that it
   raised. Otherwise a helper that raises the wrong message still passes its own tests, and you have
   only moved Assertion Roulette into the helper.
4. **The negated form fails correctly**, where the framework supports negation (`.not`, `refute`).

Asserting that an assertion fails, per stack:

| Stack | Mechanism |
|-------|-----------|
| Elixir / ExUnit | `assert_raise ExUnit.AssertionError, fn -> assert_valid_invoice(bad) end`; inspect `err.message` for the field name |
| Python / pytest | `with pytest.raises(AssertionError, match="unit_price"):` |
| Jest / Vitest | `expect(() => expect(bad).toBeValidCheckout()).toThrow(/orderId/)` |
| GoogleTest | `EXPECT_NONFATAL_FAILURE(AssertValidInvoice(bad), "unit_price")` for `EXPECT_*`-based helpers; `EXPECT_FATAL_FAILURE` for `ASSERT_*`-based ones (the latter requires the statement to run in a separate function) |
| Unity (C) | Unity aborts via `longjmp`; wrap the call in `TEST_PROTECT()` so the harness regains control, and assert that the failure was recorded rather than letting it abort the test |

```python
def test_assert_valid_invoice_rejects_a_negative_line():
    bad = an_invoice().with_line(qty=-1).build()

    with pytest.raises(AssertionError, match=r"line\[0\]\.qty"):
        assert_valid_invoice(bad)
```

**The general principle: test infrastructure that can silently no-op must be tested.** That extends
past assertions to factories that can silently produce an object missing the field under test, fixture
helpers that can silently seed nothing, custom matchers, and any wait/poll helper that can return
immediately without waiting. The test is the same shape in each case: prove it does its job, and prove
it complains when it cannot.

Mutation-testing tie-in, and the cheapest way to find this problem in an existing suite: an assertion
that always passes shows up as a *cluster* of surviving mutants across every test that calls it. A
module whose mutation score is anomalously low relative to its assertion density is very often one
broken helper, not forty weak tests.

> For running that measurement and reading survivor clusters, see [defect-seeding-and-mutation-testing.md](defect-seeding-and-mutation-testing.md).

## Single-Assert Style

### The claim, and the real motivation

"One assertion per test" is usually presented as a style preference. The actual mechanism is
information loss: a test stops at its first failed assertion. With N assertions in one test you learn
about failure #1 and nothing about #2..N until you fix #1 and rerun. On a broad breakage that is N
sequential debug cycles where a split suite would have told you everything on the first run.

### The correction most style guides get wrong

The useful rule is **one *logical* assertion — one reason to fail** — not one `assert` statement.

| Verification | Logical assertions | Verdict |
|--------------|-------------------|---------|
| Three fields of one returned record | 1 | One test. Better as an Expected Object |
| Return value + a DB row written | 2 | Two tests |
| Return value + an email sent | 2 | Two tests |
| Nine fields checked by one Custom Assertion | 1 | One test, one physical assert |
| A list's length + its first element's shape | 1 (usually) | One test; both describe the same result |

The test: from the test *name* alone, can you state the single promise that broke? If not, split it.

### What it buys, what it costs

| Buys | Costs |
|------|-------|
| Precise failure localization — the name identifies the defect | Setup duplication across the split tests |
| Test names that state exactly one behavior | Suite runtime when setup is expensive and now runs N times |
| Failing-test *count* estimates breakage size | Pressure toward tests so granular they assert implementation details |

The mitigations are asymmetric and worth stating plainly: setup duplication is fixed by Delegated
Setup and Creation Methods, **not** by merging tests back together. Runtime is fixed by making the
fixture cheaper (Fresh Fixture in memory, Transaction Rollback), not by amortizing one expensive
fixture over a mega-test. The third cost is the real one and has no mechanical fix — a suite of
forty one-line tests asserting each field of a struct separately is worse than one Expected Object
comparison, because it is now coupled to the struct's shape in forty places.

### The techniques that make it practical

Expected Object, Custom Assertion, and Verification Method each collapse many *physical* asserts into
one *logical* one. That is the bridge: you get the localization benefit without paying the
duplication cost, because you never had to split the test in the first place.

```js
// Before — 8 scattered asserts; failure #1 hides the rest, and the report says "expected 200"
const res = await checkout(cart);
expect(res.status).toBe(201);
expect(res.body.orderId).toMatch(/^ord_/);
expect(res.body.total).toBe('12.00');
expect(res.body.currency).toBe('USD');
expect(res.body.lines).toHaveLength(2);
expect(res.body.lines[0].sku).toBe('SKU-9');
const row = await db.orders.find(res.body.orderId);
expect(row.state).toBe('paid');
```

```js
// After — two logical assertions, so two tests; each reports the exact differing field
it('returns the created order', async () => {
  const res = await checkout(cart);

  expect(res.status).toBe(201);
  expect(res.body).toMatchObject({
    orderId: expect.stringMatching(/^ord_/),
    total: '12.00', currency: 'USD',
    lines: [{ sku: 'SKU-9' }, { sku: 'SKU-4' }],
  });
});

it('marks the order paid', async () => {
  const res = await checkout(cart);

  await expect(db.orders.find(res.body.orderId)).resolves.toBeValidPaidOrder();
});
```

The first test's failure now prints a structural diff naming `currency` — better than either the
original chain (which stops at `status`) or eight separate one-line tests (which duplicate the
checkout call eight times).

### Soft assertions as the counter-technique

Aggregating assertions so *all* failures report at once: `assertAll`-style APIs in JUnit 5,
`expect.soft` in Playwright, `expect.soft` in Vitest, and aggregation plugins in pytest. The trade is
explicit — you give up "the test stops at the first problem" in exchange for a complete failure
report from one run.

| Aggregate when | Keep hard assertions when |
|----------------|--------------------------|
| Re-running to find the next failure is expensive (E2E, browser, deployed environment) | The test is fast; rerunning costs nothing |
| The assertions are genuinely independent observations of one page/response | A later assertion is meaningless if an earlier one failed |
| You are auditing (a11y sweep, schema conformance) and want the full list | A failed precondition makes the rest nonsense or crash confusingly |

Failure mode: soft assertions on a unit test hide the fact that the test has three reasons to fail and
should have been three tests. They make the smell comfortable instead of removing it. Soft assertions
are a report-quality tool for expensive tests, not a default.

### Arrange-Act-Assert and the one-act rule

The stronger and much less-argued sibling rule: **a test should have exactly one act.** Multiple acts
in a test is a sequence test masquerading as a unit test — and it is what people usually mean when
they complain about multiple asserts. Two calls to the SUT means two behaviors, and when the test
goes red you cannot tell which call broke without reading the body.

Legitimate exception: the sequence *is* the requirement (a state machine, an idempotency check, a
"second call returns cached" test). Then name the test after the sequence, and assert only the end
state plus the transitions the name promises.

### Stated position

**One act. One logical assertion. Physical assert count is irrelevant.** Reach for Expected Object,
Custom Assertion, and Verification Method before splitting a test into eight; split when the test has
genuinely two reasons to fail; use soft assertions only where a rerun is expensive.

**Assertion Message discipline** rides along with this: add a message wherever the assertion's own
output is ambiguous — inside loops, on booleans, on collection membership. Skip it where the framework
already prints a useful diff. A message restating the code (`assert x == 1, "x should be 1"`) is
noise; one supplying context (`"user #{u.id} in tenant #{t.slug}"`) is signal.

**Never assert inside a conditional.** `if cond, do: assert(...)` is Conditional Test Logic; the test
can pass by never reaching the assertion.

> For the smells these rules prevent — Assertion Roulette, Missing Assertion, Sensitive Equality, Over-Assertion — and their refactorings, see [test-smells-and-refactorings.md](test-smells-and-refactorings.md).

## Test Organization

| Pattern | Structure | Choose when |
|---------|----------|-------------|
| **Testcase Class per Class** | One test file per production class/module | Default. Easy to locate; matches most tooling conventions |
| **Testcase Class per Feature** | One file per behavior spanning several classes | The feature genuinely cuts across modules (checkout, auth flow) |
| **Testcase Class per Fixture** | One file per distinct fixture configuration | Setup is expensive or divergent enough that grouping by fixture beats grouping by SUT |

The three are not exclusive: `AccountTest` (per class), `WithdrawalFlowTest` (per feature), and
`EmptyAccountTest` / `OverdrawnAccountTest` (per fixture) can coexist. What kills a suite is
**General Fixture** — one setup serving every test in a large per-class file, of which each test uses
15%.

Supporting patterns:

- **Test Suite Object** — a programmatically assembled collection of tests. Modern runners build suites
  from tags/marks (`@tag :slow`, `pytest.mark.integration`, `--grep`). Prefer tags to hand-built suites;
  hand-built suites drift out of sync with the files.
- **Test Utility Method** — any helper called by tests. Keep them in a test-support namespace, not
  inline in one spec file where three other files can't find them.
- **Test Helper Class** — utility methods grouped into a class/module when they share state or config
  (a `TestHttpServer`, a `ClockControl`). Helper classes need their *own* tests once they contain
  logic — a bug in a helper silently weakens every test that uses it.

Placement rule: a helper used by one file lives in that file; used by two, move it to shared support.
Deferring this creates duplicated near-identical helpers whose divergence causes tests to pass for
different reasons.

## Fixture Setup Patterns (Overview)

Brief here; the strategy tradeoffs and DB-specific mechanics live elsewhere.

| Pattern | What it is | Cost |
|---------|-----------|------|
| **Inline Setup** | Fixture built in the test body | Verbose; duplicated. But maximally obvious — the default for a test with unusual needs |
| **Delegated Setup** | Test calls named Creation Methods | The sweet spot for most suites |
| **Implicit Setup** | Framework hook (`setup`, `beforeEach`, autouse fixture) | Invisible from the test body — the primary source of Mystery Guest and General Fixture |
| **Creation Method** | Named function returning a ready object: `create_overdrawn_account()` | Needs naming discipline or you get 40 near-duplicates |
| **Anonymous Creation Method** | Creation Method that fills every irrelevant field with don't-care values | Best tool against Irrelevant Information; requires unique-value generation to avoid collisions |
| **Object Mother** | A class of Creation Methods returning canonical, named specimens | Grows into a General Fixture in a different costume if specimens accrete fields |
| **Test Data Builder** | Fluent construction with defaults + overrides: `AnOrder().with_lines(3).paid().build()` | Most flexible, most code. Earns its keep past ~30 tests on the entity |

The choice rule: **make the values the test depends on visible in the test, and everything else
invisible.** An Anonymous Creation Method makes irrelevance explicit; an Implicit Setup makes
relevance invisible. That is the whole tradeoff.

```python
# Test Data Builder — only the relevant field is stated
order = an_order().with_line(qty=0).build()
assert_raises(EmptyLine, lambda: checkout(order))
```

> For strategy selection (fresh vs shared, transient vs persistent) and teardown mechanics, see [fixture-management.md](fixture-management.md).
> For building a factory/builder framework from scratch, see [fixture-framework-design.md](fixture-framework-design.md).

## Teardown Patterns

| Pattern | Mechanism | Use when |
|---------|-----------|----------|
| **Garbage-Collected Teardown** | Do nothing; the runtime reclaims it | In-memory fixtures only. Free, so prefer it: design fixtures to need no teardown |
| **Automated Teardown** | Registry records every created resource; a single hook destroys them | Fixtures create resources at unpredictable depth (factories calling factories) |
| **In-line Teardown** | Cleanup written at the end of the test | Rare — skipped when assertions raise. Only acceptable with a `defer`-style construct |
| **Implicit Teardown** | Framework hook after each test | The default for framework-managed resources |
| **Table Truncation** | Truncate/DELETE affected tables between tests | Databases without usable transaction nesting; fast but destroys parallelism |
| **Transaction Rollback** | Wrap each test in a transaction, roll back | The best DB answer where available (Ecto SQL Sandbox, pytest-django, Rails). Breaks when the SUT commits or spawns another connection |

Two rules:

1. **Register teardown at acquisition time, not at the end of the test.** `on_exit`,
   `request.addfinalizer`, `t.Cleanup`, `afterEach` closures, RAII. This survives assertion failures
   and early returns.
2. **Teardown failures must be loud.** A swallowed teardown error becomes a mystery failure three
   tests later, in a test that is correct.

Complex Teardown — more than a couple of lines, or containing conditionals — is a smell, not a
pattern. It signals that the fixture strategy is wrong.

## Result Verification for Hard Cases

### Approval Tests / Golden Master

Instead of asserting fields, serialize the whole output and compare to a reviewed baseline file. The
right tool for: report generators, rendered documents, compiler/formatter output, complex API
payloads, and characterizing legacy code before refactoring it.

Discipline, all of which is mandatory — without it, approval tests become a rubber stamp:

| Requirement | Why | Failure if skipped |
|-------------|-----|-------------------|
| **Baselines are reviewed like code** | The baseline *is* the assertion | An approved-blind baseline asserts current behavior, including its bugs |
| **Serialization is deterministic** | Map order, float formatting, set ordering, locale | Test fails on another machine; team learns to re-approve reflexively |
| **All volatile fields scrubbed** | Timestamps, UUIDs, hostnames, durations | Same as above, daily |
| **Diffs are small** | One 4,000-line baseline hides a one-character change | Reviewer approves without reading |
| **One approval per behavior** | Not one giant snapshot of everything | A single change reddens forty baselines; batch re-approval follows |

```js
// Jest snapshot with volatility scrubbed and scope kept small
expect(renderInvoice(order)).toMatchSnapshot({
  issuedAt: expect.any(String),
  invoiceId: expect.stringMatching(/^inv_/),
});
```

Anti-pattern to name out loud: `--update-snapshots` run as a reflex on every red. At that point the
test asserts "the code does what the code does." If your team does this, delete the snapshots and
write assertions — an absent test is more honest than a lying one.

Approval tests are also the standard entry move on untested legacy code (Feathers, *Working
Effectively with Legacy Code*): pin current behavior, refactor, watch the pin. Delete or narrow the
pin once real tests exist.

### Humble Object

When behavior is entangled with an untestable boundary (a UI framework, a hardware driver, a cron
entry point, a `main()`), split it: move all logic into a plain testable object, and leave a *humble*
adapter at the boundary that does nothing but delegate. Test the object exhaustively; leave the
adapter to a handful of integration tests.

```elixir
# Humble boundary: no logic worth testing
def handle_info(:tick, state) do
  {:noreply, ScanScheduler.advance(state, DateTime.utc_now())}
end
# Testable object: pure, clock injected as an argument
def advance(state, now), do: ...
```

The tell that you need it: a test that requires starting a GenServer, a browser, or a device to
verify an arithmetic decision. Humble Object is the general form of dependency injection for clocks,
randomness, and I/O — the same move that removes three of the five flake causes.

> For the flake taxonomy this prevents, see [flaky-tests-and-determinism.md](flaky-tests-and-determinism.md).

## Test Doubles — Pointer Only

The five kinds (Dummy, Stub, Spy, Mock, Fake) are defined in SKILL.md's taxonomy table. What matters
for *this* file: doubles are how you control indirect inputs and observe indirect outputs, and the
choice of double follows from which of those you need — nothing else.

| You need to… | Use |
|--------------|-----|
| Fill an unused parameter | Dummy |
| Control an indirect input | Stub |
| Observe an indirect output, loosely | Spy |
| Require an indirect output, strictly | Mock |
| Get realistic behavior cheaply | Fake |

> For the full taxonomy, seam construction, don't-mock-what-you-don't-own, over-mocking failure modes, and per-stack idioms (Mox, MSW, `unittest.mock`, CMock), see [test-doubles-and-mocking.md](test-doubles-and-mocking.md).

## Pattern Index

| Pattern | Intent (one line) | Reach for it when |
|---------|-------------------|-------------------|
| **Four-Phase Test** | Structure every test as Setup / Exercise / Verify / Teardown | Always |
| **Test Method per requirement** | One test per promised behavior | Always |
| **Testcase Class per Class** | One test file per production module | Default organization |
| **Testcase Class per Feature** | One file per cross-cutting behavior | The behavior spans modules |
| **Testcase Class per Fixture** | One file per fixture configuration | Setup diverges sharply within a module |
| **Test Suite Object** | Programmatic grouping of tests | Prefer tags; use only where tags can't express it |
| **Test Utility Method** | Shared helper called by tests | A helper is needed by ≥2 files |
| **Test Helper Class** | Grouped utilities with their own state | Helpers share config (test server, clock control) |
| **State Verification** | Assert on returned value or resulting state | Default verification style |
| **Behavior Verification** | Assert on calls made to DOCs | The interaction *is* the requirement |
| **Expected Object** | Compare one whole expected value | Multiple field assertions on one result |
| **Custom Assertion** | Named domain check with a good message | The same non-trivial check recurs |
| **Verification Method** | Extract the whole Verify phase | Many tests share an outcome shape |
| **Delta Assertion** | Assert on change, not absolute value | Baseline is shared or not under your control |
| **Guard Assertion** | Fail fast if the fixture is wrong | A confusing downstream failure keeps recurring |
| **Assertion Message** | Explain an otherwise-opaque assertion | Booleans, loops, membership checks |
| **Tested Custom Assertion** | Give the assertion helper its own pass/fail/message tests | Always, once a helper exists — it fails silently otherwise |
| **Soft / aggregated assertion** | Report all failures from one run | Expensive tests only (E2E, deployed environments) |
| **Inline Setup** | Build the fixture in the test body | One-off, unusual fixture |
| **Delegated Setup** | Test calls named Creation Methods | Most tests, most of the time |
| **Implicit Setup** | Framework `setup`/`beforeEach` hook | Genuinely universal fixture only |
| **Creation Method** | Named function returning a ready object | Repeated construction |
| **Anonymous Creation Method** | Fills irrelevant fields with don't-cares | Irrelevant Information is obscuring the test |
| **Object Mother** | Class of named canonical specimens | A small stable set of well-known entities |
| **Test Data Builder** | Fluent defaults + overrides | Entity has many fields and many variants |
| **Garbage-Collected Teardown** | No teardown at all | In-memory fixtures — design toward this |
| **Automated Teardown** | Registry + single destroy hook | Resources created at unpredictable depth |
| **Implicit Teardown** | Framework after-hook | Framework-managed resources |
| **In-line Teardown** | Cleanup at end of test | Only with `defer`-style guarantees |
| **Table Truncation** | Empty tables between tests | No usable transaction nesting |
| **Transaction Rollback** | Wrap and roll back each test | The default DB isolation where supported |
| **Approval / Golden Master** | Compare serialized output to a reviewed baseline | Output is large and tedious to assert; pinning legacy behavior |
| **Humble Object** | Move logic out of an untestable boundary | Testing requires booting a framework to check a decision |
| **Test Double** (5 kinds) | Stand in for a DOC | You must control indirect input or observe indirect output |

## Sources

- Gerard Meszaros, *xUnit Test Patterns: Refactoring Test Code*, Addison-Wesley, 2007 (Martin Fowler Signature Series) — the source of every pattern name above.
- Martin Fowler, *Mocks Aren't Stubs* — the State vs Behavior verification split.
- Michael Feathers, *Working Effectively with Legacy Code* — seams, and characterization (approval) tests on untested code.
