# Test Doubles and Mocking

Deep reference on Meszaros's five-double taxonomy, the classicist/mockist schism, seam
construction (Feathers), the "don't mock what you don't own" rule, and per-stack idioms for
Elixir, JS/TS, Python, and C/C++. Read this when choosing a double for a specific seam, when a
suite has too many mocks and too little confidence, or when wiring up Mox/jest.mock/unittest.mock/CMock.

## The Five Doubles, Precisely

SKILL.md gives the summary table. This is the operational detail: what each one costs you when
it's wrong, and how to tell two similar-looking doubles apart at the call site.

**Dummy** — occupies a parameter slot the SUT never touches. If the SUT ever touches it, the test
was wrong about the SUT's behavior, and the dummy should have been a stub. A `nil` or a
zero-value struct is usually enough. Failure mode: giving a dummy real behavior "just in case" —
that's scope creep into Stub territory and it hides which inputs actually matter.

**Stub** — returns canned answers to *queries* (calls that return data, cause no side effect
you care about). It controls indirect input to the SUT. A stub never fails the test itself;
you assert on the SUT's resulting state, not on whether the stub was called. Failure mode:
asserting `stub_was_called_with(x)` — that's using a Stub as a Mock, and it couples the test to
*how* the SUT gets its answer instead of *what* the SUT does with it.

**Spy** — a Stub that also records what happened to it, inspected *after* the exercise phase.
The distinction from Mock is procedural, not structural: a Spy's recorded calls are examined in
the verify phase with an ordinary assertion; a Mock verifies itself (or fails during
`verify_on_exit!`/`.verify()`) as an intrinsic part of its contract. Use a Spy when you want the
option to check an interaction but don't want the test to fail on interactions you didn't think
to constrain — it's the less brittle choice for "did roughly the right thing happen."

**Mock** — pre-programmed with expectations before the exercise phase; fails the test itself if
the expected calls don't happen, happen in the wrong order (if order was expressed), or happen
with the wrong arguments. Reserve Mocks for the tests where the interaction sequence *is* the
requirement: "on failure, publish exactly one `OrderFailed` event and do not call the payment
gateway again." Failure mode: reaching for a Mock as the default double for every collaborator —
this is the single biggest driver of Fragile Test (Interface Sensitivity, Overspecified
Software; see `test-smells-and-refactorings.md`).

**Fake** — a real, working, lighter-weight implementation: an in-memory repository backing the
same behavioral contract as the production one, SQLite standing in for Postgres, a local
filesystem tree standing in for S3. A Fake is not told what to expect; it just works, and the
SUT's real logic runs against it. Verifies nothing about interaction — you assert on the Fake's
resulting state or on the SUT's return value. Highest build cost of the five, lowest maintenance
cost over the suite's life, because it can't drift from an interface signature the way a
hand-rolled Stub/Mock can (see mock drift, below) — provided the Fake itself is kept honest by a
contract test (see "Don't mock what you don't own").

### Decision Flowchart

```
                    Does the SUT ever call this collaborator?
                                |
                 no ------------+------------ yes
                  |                            |
               DUMMY              Does the SUT read a return value
                                   from the call (a query)?
                                              |
                          yes ----------------+---------------- no (side-effecting call)
                           |                                              |
              Do you need to assert                          Is the occurrence/argument/order
              on the call itself, or only                    of this call THE requirement
              on what the SUT does next?                     under test?
                    |            |                                |              |
             call itself   only what's next             yes (interaction        no (just needs
                  |               |                      is the behavior)        to happen so
                SPY            STUB                            |                the SUT can
             (assert after,                                  MOCK              proceed)
              non-fatal)                                (self-verifying,             |
                                                           fails the test)     Does behavior
                                                                                need to be
                                                                                realistic /
                                                                                stateful across
                                                                                calls?
                                                                                    |
                                                                        yes --------+-------- no
                                                                         |                     |
                                                                       FAKE                  STUB
                                                                (in-memory impl,      (canned per-call
                                                                 own contract test)     return value)
```

> For the smell names produced by picking the wrong branch here, see
> [test-smells-and-refactorings.md](test-smells-and-refactorings.md).

## The Rule: Stub Queries, Mock Commands, Fake Collaborators

This compresses to three cases. Command-Query Separation (Meyer) is what makes the split
mechanical rather than a judgment call: a **query** returns data and (should) cause no
observable side effect; a **command** causes a side effect and (should) return nothing
meaningful.

**Stub queries.** `PriceCatalog.lookup(sku)`, `Clock.now()`, `FeatureFlags.enabled?(:x)` are
queries. Control their answer with a Stub; never assert they were called — that's testing the
SUT's plumbing, not its behavior.

```elixir
# Elixir — stub a query via Mox, assert on the SUT's OUTPUT, not the call
test "applies member discount" do
  Mox.stub(PricingMock, :lookup, fn "SKU1" -> {:ok, %{price: 1000}} end)
  assert Checkout.total(cart, member: true) == 900
end
```

**Mock commands whose occurrence is the requirement.** `EmailSender.send/1`,
`PaymentGateway.charge/1`, `AuditLog.record/1` are commands. When the spec is "send exactly one
welcome email" or "never double-charge," the interaction *is* the behavior, so verify it
strictly.

```javascript
// JS/TS (vitest) — mock a command whose call count is the spec
test("sends exactly one welcome email on signup", async () => {
  const sendMock = vi.fn().mockResolvedValue(undefined);
  await signUp({ email: "a@b.com" }, { sendWelcomeEmail: sendMock });
  expect(sendMock).toHaveBeenCalledTimes(1);
  expect(sendMock).toHaveBeenCalledWith("a@b.com");
});
```

**Fake collaborators with real, stateful behavior.** A repository, a cache, a queue — anything
the SUT reads back from after writing — wants a Fake, not a Stub. Stubbing per-call return
values for a stateful collaborator forces you to hand-simulate its state machine inside the
test, which duplicates (and drifts from) the real implementation's logic.

```python
# Python — fake repository, not a stub returning canned reads
class InMemoryUserRepo:
    def __init__(self):
        self._rows = {}
    def save(self, user):
        self._rows[user.id] = user
    def find(self, user_id):
        return self._rows.get(user_id)

def test_promote_sets_role():
    repo = InMemoryUserRepo()
    repo.save(User(id=1, role="member"))
    promote(repo, user_id=1, to_role="admin")
    assert repo.find(1).role == "admin"
```

## Classicist vs. Mockist (Detroit vs. London)

**Classicist (Detroit school — Beck, Fowler)**: exercise real collaborators wherever they're
fast and deterministic; double only the boundary of the system (network, clock, randomness,
filesystem, paid APIs). Verification is **state-based** — assert on return values and resulting
state. Optimizes for: tests that survive refactoring of internal call structure; tests that
catch integration mistakes for free, because real objects are actually wired together.
Costs: slower to isolate a failure to one unit when several real collaborators are chained;
requires either a fast in-process object graph or Fakes at the persistence boundary to stay
quick.

**Mockist (London school — Freeman, Pryce, *Growing Object-Oriented Software, Guided by Tests*)**:
double every collaborator across an object's boundary, drive the SUT through **outside-in TDD**,
and use interaction verification (Mocks) to both specify and confirm each collaborator
conversation. Optimizes for: tests that pin down exactly one unit's contract with its
neighbors, useful when the neighbors don't exist yet or when designing an interface
top-down. Costs: tests couple tightly to the current call graph — refactor how the SUT talks to
its collaborators (without changing observable behavior) and the mocks-based tests break anyway,
which is the textbook cause of Overspecified Software and Fragile Test.

**Practical position for this skill**: default to **state verification** (classicist) at the
unit and integration layers — it is the style that survives refactors and gives the mutation
score the best return per test. Reach for **behavior verification** (mockist, real Mocks) only
when the interaction itself is the acceptance criterion:

- "sends exactly one confirmation email"
- "does not call the payment API more than once for the same idempotency key"
- "publishes the domain event before returning to the caller" (order matters, ordering *is* the contract)

If you find yourself writing `expect(collaborator).toHaveBeenCalledWith(...)` for a query whose
return value you could just assert on directly, you've defaulted to mockist without meaning to —
switch it to a Stub plus a state assertion.

> For where classicist vs. mockist tradeoffs intersect suite-wide sizing, see
> [test-strategy-and-architecture.md](test-strategy-and-architecture.md).

## Seams (Feathers)

A **seam** (Michael Feathers, *Working Effectively with Legacy Code*) is a place you can alter
behavior without editing the code at that spot — the prerequisite for inserting any test double
at all. Legacy code frequently has none; introducing the minimum seam needed, and no more, is
the actual skill.

**Object seam** — polymorphism/interface substitution. The SUT depends on an abstraction, and
you inject a different implementation at construction or call time. This is the seam you want by
default: it's explicit, typed (where the language supports it), and requires no runtime tricks.

**Preprocessing seam** — a compile-time or macro-level substitution point (C/C++ `#ifdef`,
conditional compilation, or a build-time selected translation unit). Use when the language has no
runtime polymorphism at the point you need it, or when the substitution must have zero runtime
cost in production (a build flag that removes a call to instrumentation entirely). Costs:
invisible from the test file itself — a reader has to know the build config to know which
implementation ran.

**Link seam** — substitute at link/load time: swap which compiled object or shared library
resolves a symbol, without recompiling the SUT. This is how C test harnesses replace a syscall
wrapper or a hardware driver without touching the source file that calls it. Costs: the
substitution lives in the build system, not the test file — same visibility problem as
preprocessing seams, worse tooling.

Over-abstracting to create a seam that will never be substituted a second time is itself a smell
— an interface with exactly one production implementation and one test implementation, added
"for testability" three years ago and never touched since, is dead ceremony. Introduce the seam
where the *design* already wants a boundary (a port to an external system, a policy that
legitimately varies), not at arbitrary internal call sites.

| Language | Object seam | Other seam options |
|---|---|---|
| Elixir | `@behaviour` + module injected via `Application.get_env/put_env` or a passed-in module argument | Compile-time `Mix.env()` branch (preprocessing-like) |
| TypeScript | `interface` + constructor/parameter dependency injection | Module-level `jest.mock`/`vi.mock` (a link-seam analogue at the module-loader level) |
| Python | Duck typing — no interface declaration needed; pass the collaborator in | `unittest.mock.patch` rewrites a name binding at import time (also a loader-level link seam) |
| C | Function pointer struct (a vtable you build by hand) passed into the SUT | Preprocessing seam (`#ifdef TEST`); link seam (weak symbols, separate test object file) |

```elixir
# Elixir — object seam via behaviour + application config
defmodule PaymentGateway do
  @callback charge(Money.t()) :: {:ok, Receipt.t()} | {:error, term()}
end

defmodule Checkout do
  def pay(amount) do
    gateway = Application.get_env(:my_app, :payment_gateway, PaymentGateway.Stripe)
    gateway.charge(amount)
  end
end
# test/support/config: config :my_app, :payment_gateway, PaymentGatewayMock
```

```c
/* C — object seam via a function-pointer struct (hand-rolled vtable) */
typedef struct {
    int (*read_temp)(void *ctx);
} sensor_ops_t;

int poll_sensor(const sensor_ops_t *ops, void *ctx) {
    return ops->read_temp(ctx);
}
/* test doubles the ops struct; production wires the real driver's ops struct */
```

> For seam construction in the context of characterization tests around legacy code, see
> [worked-example-legacy-suite-rehab.md](worked-example-legacy-suite-rehab.md).

## Don't Mock What You Don't Own

Mocking a third-party type couples your test suite to that library's *current* API shape, not
to a contract you control. When the library changes a method signature, adds a required
argument, or changes async semantics, your mocks keep passing — green while the real integration
is broken — because nothing re-checks the mock against reality.

**The fix: wrap it.** Write a thin **anti-corruption layer** (Evans, *Domain-Driven Design*) —
one narrow interface in your own code, expressed in your domain's vocabulary, with exactly the
operations you need. Mock *your* wrapper's interface, never the third-party client directly.

```typescript
// TS — wrapper you own; mock THIS in unit tests, never the Stripe SDK client directly
export interface PaymentProcessor {
  charge(amountCents: number, customerId: string): Promise<{ receiptId: string }>;
}

export class StripePaymentProcessor implements PaymentProcessor {
  constructor(private stripe: Stripe) {}
  async charge(amountCents: number, customerId: string) {
    const intent = await this.stripe.paymentIntents.create({
      amount: amountCents, currency: "usd", customer: customerId,
    });
    return { receiptId: intent.id };
  }
}
```

**The corollary you must not skip**: the wrapper itself needs an **integration or contract
test against the real thing** (or a high-fidelity Fake/sandbox), run less often than the unit
suite but run somewhere in CI. Without it, you've only moved the mock-drift risk from every
call site to one call site — real progress, but the wrapper can still silently drift from the
real API if nothing ever exercises it for real. Pact or a recorded-cassette contract test
(VCR/WireMock) against Stripe's test-mode API is what closes that gap.

> For contract-test mechanics (Pact, provider verification, cassette recording), see
> [contract-and-integration-testing.md](contract-and-integration-testing.md).

## Over-Mocking Failure Modes

**Tests pass while the system is broken.** Every collaborator between the SUT and the real
failure point was mocked with an assumption that turned out to be wrong (e.g., the mocked
repository silently accepts a duplicate key that the real Postgres unique index would reject).
The suite is green; production 500s. Fix: push the boundary of what's real outward — Fake the
repository against the same schema/constraints, or add one integration test per seam that
exercises the real dependency.

**Tests assert the implementation, not the behavior.** `expect(calculateTotal).toHaveBeenCalled()`
tells you a function ran, not that the total is right. This is usually a symptom of mocking a
collaborator that should have just been left real (it was pure, fast, deterministic — a
classicist would never have doubled it) or of verifying a call that has no business being part
of the spec. Fix: delete the interaction assertion, assert on the observable output instead.

**Mock drift when the real collaborator's signature changes.** A hand-written mock encodes the
collaborator's interface as of the day it was written. Add a required parameter to the real
function and every mock silently continues returning its canned value — nothing fails until
production. Fix: generate mocks from the real interface where the language supports it
(Mox requires a `@behaviour` the real module also implements, so a signature change breaks the
mock at compile time; Python's `unittest.mock.patch(..., autospec=True)` and Jest's
auto-mocking from TypeScript types close the same gap in their ecosystems). Where no such
guarantee exists (hand-rolled JS mocks with no type checking), the wrapper's contract test
(above) is the only backstop.

**One internal call changes, forty tests break.** Every one of those forty tests mocked an
internal implementation detail (a private helper, an internal call order) rather than the
public contract of the unit. This is Overspecified Software and Interface Sensitivity
(`test-smells-and-refactorings.md`) at suite scale — the fix is Extract Method or an Introduce
Expected Object–style refactor to loosen the assertions to the actual public behavior, not to
add more mocks to compensate.

| Symptom | What's actually wrong | Fix |
|---|---|---|
| Suite green, prod broken | Mocked assumption about a collaborator is stale or wrong | Fake against real schema/contract; add one real integration test per seam |
| Assertions read `expect(fn).toHaveBeenCalled()` for pure logic | Doubling a collaborator that should have stayed real | Remove the double, assert on return value/state |
| Mock still passes after the real API changed | No type/behaviour link between mock and real interface | `@behaviour` (Elixir), `autospec=True` (Python), typed mocks (TS); else a contract test |
| One internal refactor breaks 40 tests | Tests assert internal call structure, not public behavior | Loosen to state verification against the public contract; delete order/arg assertions that weren't part of the spec |
| Test suite can't explain what it's testing without reading the mock setup | Mock returns don't map to a named scenario | Object Mother / Test Data Builder for mock inputs (`fixture-management.md`) |

## Partial Mocks and Spying on the SUT

A **partial mock** — mocking some methods of a class while leaving others real, or spying on the
SUT's *own* method to verify it called another method on itself — is usually a design smell: it
means the class has two responsibilities pretending to be one, and the test is compensating for
weak decomposition instead of the code being split.

```javascript
// Smell: spying on the SUT itself
const spy = vi.spyOn(OrderService.prototype, "sendConfirmation");
orderService.placeOrder(order);
expect(spy).toHaveBeenCalled();
// If sendConfirmation is worth verifying independently, it belongs on a
// collaborator OrderService depends on — extract it and mock THAT.
```

Rare legitimate cases: instrumenting a large legacy class you are mid-refactor on, where a
partial mock is a temporary scaffold to characterize current behavior before extraction (see
`worked-example-legacy-suite-rehab.md`); or a genuinely single-responsibility class where one
method is expensive/non-deterministic (e.g., `fetchFromCache` that falls back to network) and
you want to force the fallback path without standing up a full seam for a one-off test. Treat
both as time-boxed, not a resting state.

## Verifying Interactions Well

**Strict vs. loose expectations.** A strict mock fails on any call not explicitly expected
(GoogleMock's default, Mox with `expect_call` and no catch-all); a loose/nice mock
(GoogleMock's `NiceMock`) ignores unexpected calls unless you assert on them. Default to strict
for the specific interaction under test, loose (or a Stub) for everything else the SUT happens
to call along the way — a strict mock on every collaborator makes the test re-fail on any
incidental new call, which is Overspecified Software again.

**Argument matchers over exact values where the exact value isn't the point.** Asserting
`chargeSpy).toHaveBeenCalledWith(expect.objectContaining({ amountCents: 900 }))` (or
`Mox.expect(..., fn %{amount_cents: 900}} = _req -> ... end)`) checks the field that matters
without pinning down incidental fields (a generated request ID, a timestamp) that will make the
test flake or require constant updating.

**Call-order verification** — GoogleMock's `InSequence`, Mox's implicit call-order checking in
private mode, Sinon's `sinon.assert.callOrder` — is legitimate *only* when order is part of the
actual contract (must acquire lock before writing; must authorize before charging). Asserting
order because "that's the order the code currently calls them in" is overspecification: it fails
the moment someone reorders two independent operations without changing behavior. Ask "would a
different order still satisfy the customer?" before asserting order at all.

## Per-Stack Idioms

**Elixir — Mox, behaviours, Bypass.** Mox requires an explicit `@behaviour` shared by the real
implementation and the mock, so a signature drift is a compile error, not a silent pass.

```elixir
Mox.defmock(PaymentGatewayMock, for: PaymentGateway)
# global mode: fine for synchronous, single-process tests
Mox.set_mox_global()
# private mode (default): each test process gets its own expectations,
# safe under `async: true` because expectations don't leak across processes
setup :verify_on_exit!   # fails the test if an `expect` was set but never called
```

Use `set_mox_global()` only when the code under test spawns other processes that must see the
same mock (breaks `async: true` isolation — pick one or the other per test module, not per
test). For HTTP boundaries, prefer **Bypass** (a real local Plug server) over mocking an HTTP
client library — it exercises real request/response encoding and is closer to a Fake than a
Mock.

**JS/TS — jest.mock hoisting, vi.mock, MSW over module mocking.** `jest.mock('./gateway')` is
hoisted to the top of the file by Babel before imports run — factory functions referencing
outer-scope variables fail with "cannot access before initialization" unless the variable is
itself declared with `var` or the mock factory avoids closing over it. Vitest's `vi.mock` has
the same hoisting behavior; use `vi.hoisted()` to declare shared mock state safely. For network
boundaries specifically, prefer **MSW (Mock Service Worker)** intercepting at the HTTP layer
over mocking the fetch/axios module — MSW handlers run the real serialization/deserialization
code path, catching bugs that a mocked module call skips entirely, and the same handlers work
in both tests and local dev. Sinon spies (`sinon.spy(obj, "method")`) fill the Spy role when not
using Jest/Vitest's built-in mock functions.

**Python — patch the use site, autospec, monkeypatch.** `unittest.mock.patch` replaces a name
binding, so it must target **where the name is looked up**, not where it's defined:
`patch("myapp.service.stripe_client")`, not `patch("stripe.client")`, if `myapp/service.py` did
`from stripe import client as stripe_client`. This is the single most common Python mocking bug.
Use `patch(..., autospec=True)` (or `create_autospec`) so the mock's signature is checked
against the real object — catches mock drift when the real function's arguments change.
Pytest's `monkeypatch` fixture is preferred over raw `patch` inside pytest suites because it
auto-reverts at teardown with no `with` block or decorator required.

```python
# patch the USE site (myapp.service), not the definition site (stripe)
@patch("myapp.service.stripe_client", autospec=True)
def test_charge_calls_stripe(mock_client):
    mock_client.charge.return_value = {"id": "ch_1"}
    result = myapp.service.process_payment(900)
    mock_client.charge.assert_called_once_with(amount=900)
```

**C/C++ — CMock, GoogleMock, link seams.** CMock generates a mock source/header pair from a C
header via Ruby-based code generation (Ceedling toolchain); the generated mock's signature comes
directly from the header, so re-running generation after a header change surfaces drift as a
compile error rather than a silent pass. GoogleMock's `NiceMock<T>` suppresses warnings about
uninteresting calls (use for collaborators that are incidental to the test); `StrictMock<T>`
fails the test on any call not explicitly expected (use for the collaborator under direct
scrutiny). Where no mocking framework fits — embedded targets, no runtime polymorphism — fall
back to link seams: compile the SUT against a test-only object file that defines the same
symbols the production `.o` would, swapped in by the test build's link line.

```cpp
// GoogleMock — StrictMock for the interaction under test, NiceMock for incidental ones
StrictMock<MockPaymentGateway> gateway;
NiceMock<MockAuditLogger> logger;  // don't care how many times it's called here
EXPECT_CALL(gateway, Charge(900)).WillOnce(Return(Receipt{"ch_1"}));
Checkout(gateway, logger).Pay(900);
```

> For build-system mechanics behind link seams and generated mocks in the C/C++ stack, see
> [stacks/c-cpp-unity.md](stacks/c-cpp-unity.md).
> For Mox setup, Bypass, and ExUnit async considerations in full, see
> [stacks/elixir-exunit.md](stacks/elixir-exunit.md).
> For MSW handler design and jest/vitest config in full, see [stacks/js-ts.md](stacks/js-ts.md).
> For pytest fixture composition alongside monkeypatch, see [stacks/python-pytest.md](stacks/python-pytest.md).
> For which fixture creation pattern supplies mock inputs (Object Mother, Test Data Builder), see
> [fixture-management.md](fixture-management.md).
