# Python Pytest

Stack-specific idioms for pytest: the fixture dependency-injection model and scopes, `conftest.py`
architecture, parametrization, mocking (`unittest.mock` vs `monkeypatch`), fakes, factory_boy,
database testing, async testing, property-based testing with Hypothesis, mutation testing,
coverage, plugins, and fuzzing with atheris. Read this after the stack-agnostic references for the
*why*; this file is the *how* in Python.

## Fixtures: Dependency Injection, Not Setup/Teardown

pytest fixtures are not xUnit `setUp`/`tearDown` — they are a dependency-injection graph. A test
declares what it needs as parameters; pytest resolves the graph, builds each fixture at most once
per scope, and tears down in reverse order.

```python
import pytest

@pytest.fixture
def db_session():
    session = create_session()
    yield session          # everything before yield = setup
    session.rollback()     # everything after yield = teardown
    session.close()

def test_insert_creates_row(db_session):
    db_session.add(Widget(name="bolt"))
    db_session.flush()
    assert db_session.query(Widget).count() == 1
```

`yield` fixtures are the Automated Teardown pattern — teardown runs even if the test raises,
because pytest drives it through the generator's `finally` semantics.

### Scopes: Isolation vs Cost

Scope controls how many times a fixture is built — the same isolation/speed tradeoff the Fixture
Strategy table names as Fresh vs Shared.

| Scope | Built once per | Isolation | Speed | When |
|-------|----------------|-----------|-------|------|
| `function` (default) | test function | Perfect | Slowest | The default — pay for isolation unless proven safe not to |
| `class` | test class | Good | Faster | `unittest.TestCase`-style classes |
| `module` | test file | Weaker | Fast | Read-only setup reused across a file |
| `package` | package dir | Weaker still | Fast | Package-wide read-only resources |
| `session` | whole run | None between tests | Fastest | Provably-immutable, expensive resources — a container, a compiled binary |

A `session`-scoped fixture that is *mutated* by any test is a Shared Fixture (mutable) — Erratic
Test's "Interacting Tests" waiting to happen. If a session fixture must expose mutable state, wrap
it in a `function`-scoped fixture that resets it:

```python
@pytest.fixture(scope="session")
def redis_conn():
    conn = redis.Redis()
    yield conn
    conn.close()

@pytest.fixture
def clean_redis(redis_conn):
    redis_conn.flushdb()   # reset before each test uses the shared connection
    yield redis_conn
```

> For the general isolation/speed tradeoff across fixture strategies, see [../fixture-management.md](../fixture-management.md).

### `request` and Finalizers

`request` exposes the requesting test's node id, markers, and params, and lets a fixture register
teardown without `yield` via `request.addfinalizer(callback)` — useful with multiple exit points or
teardown built inside a helper function. `request.param` is how indirect parametrization (below)
delivers a value into a fixture.

### Fixture Overriding by Directory: `conftest.py`

A fixture in `conftest.py` is visible to every test below it, without import. A subdirectory
**overrides** a parent fixture by redefining the same name — `tests/conftest.py` can define
`user()` as `real_user_factory()`, while `tests/integration/conftest.py` redefines `user()` as
`seeded_db_user()`, and pytest resolves to the nearest one up the tree. This is the mechanism, not
a workaround — use it to give a subtree its own fixture policy (DB-backed `user` for integration,
in-memory for unit) without touching test bodies.

### The Giant Root `conftest.py` Failure Mode

Every fixture in the root `conftest.py` is implicitly available to every test in the repo — the
**General Fixture** smell delivered as a first-class feature. A file using none of forty fixtures
still pays their collection cost, and no reader can tell which fixtures a test depends on without
grepping upward through the tree.

Symptom: root `conftest.py` exceeds a few hundred lines, spans unrelated subsystems, and nobody can
delete an entry without running the full suite to see what breaks. Fix: push fixtures down to the
directory that owns the concept; keep the root file to truly universal fixtures and plugin wiring.

> For the General Fixture smell and its refactoring, see [../test-smells-and-refactorings.md](../test-smells-and-refactorings.md).

### `autouse`: Rare, and Named When Used

`autouse=True` injects a fixture into every test in scope without it appearing as a parameter —
Implicit Setup. The test body gives no clue the fixture ran, making it a **Mystery Guest**.

```python
@pytest.fixture(autouse=True)
def _reset_feature_flags():
    flags.clear()
    yield
    flags.clear()
```

Legitimate uses are narrow: resetting truly global state (env vars, a module cache, feature flags)
where naming it everywhere is pure noise. Anything that affects *what the test verifies* — seeded
data, mocked collaborators — must be an explicit, named fixture parameter. Autouse for hygiene,
never for setup a test's assertions depend on.

> For Mystery Guest and Implicit Setup, see [../test-smells-and-refactorings.md](../test-smells-and-refactorings.md).

### Parametrized Fixtures

A fixture can itself be parametrized, running *every test that uses it* once per value — distinct
from `@pytest.mark.parametrize`, which parametrizes one test function:

```python
@pytest.fixture(params=["sqlite", "postgres"], ids=["sqlite", "postgres"])
def engine(request):
    return make_engine(request.param)

def test_insert_roundtrip(engine):
    ...  # runs twice: once per backend
```

Use this when the *fixture's identity* should vary across a whole family of tests; use
`@pytest.mark.parametrize` when only one test cares about the variation.

## Parametrization

`@pytest.mark.parametrize` is example-based equivalence partitioning made explicit: each tuple is
one partition's representative.

```python
@pytest.mark.parametrize("amount,expected", [
    (0, "free"),
    (999, "free"),
    (1000, "paid"),
    (-1, pytest.param("paid", marks=pytest.mark.xfail(reason="negative amounts unhandled, TICKET-42"))),
], ids=["zero", "below-threshold", "at-threshold", "negative"])
def test_pricing_tier(amount, expected):
    assert pricing_tier(amount) == expected
```

`ids=` is not cosmetic — without it a failure reports `test_pricing_tier[amount2-expected2]`;
with it, `test_pricing_tier[at-threshold]`. `xfail(strict=True)` turns an unexpected pass into a
failure, surfacing a fix that was never followed by a test update.

### Stacking Parametrize for a Cross-Product

Stacking decorators multiplies them — every combination runs:

```python
@pytest.mark.parametrize("role", ["admin", "member", "guest"])
@pytest.mark.parametrize("action", ["read", "write", "delete"])
def test_permission_matrix(action, role):
    assert can(role, action) == EXPECTED[(role, action)]
    # 3 x 3 = 9 runs
```

Exhaustive, not pairwise — fine at 9 cases, a liability at 7 parameters (128+). Past what's
enumerable by hand, generate a reduced pairwise set and feed it in as one parametrize list.

> For generating a reduced combination set instead of a full cross-product, see [../combinatorial-testing-oats.md](../combinatorial-testing-oats.md).

### Indirect Parametrization Through Fixtures

`indirect=True` routes a parametrize value through a fixture instead of straight into the test —
useful when the "value" needs setup logic first:

```python
@pytest.fixture
def user(request):
    return UserFactory(plan=request.param)   # request.param = the parametrize value

@pytest.mark.parametrize("user", ["free", "pro", "enterprise"], indirect=True)
def test_export_limit(user):
    assert export_limit(user) == PLAN_LIMITS[user.plan]
```

Without `indirect=True`, `user` is just the string `"free"`; with it, `user` is what the fixture
built from that string.

## Mocking

### `unittest.mock` vs `monkeypatch`

Both patch attributes for the test's duration. `monkeypatch` is pytest's built-in fixture, undoes
automatically, and reads better for simple attribute/env/dict/cwd patches
(`monkeypatch.setenv("API_KEY", "x")`). `mock.patch` (decorator, context manager, or the `mocker`
fixture from pytest-mock) gives call-verification assertions monkeypatch doesn't:

```python
def test_calls_downstream_once(mocker):
    spy = mocker.patch("billing.gateway.charge")
    process_order(order)
    spy.assert_called_once_with(order.total, currency="USD")
```

Use `monkeypatch` for simple Stub swaps; use `mock.patch`/`mocker` when you need a Mock in the
Meszaros sense — the interaction itself is what's under verification.

### The Rule: Patch Where the Name Is Looked Up

The single most common Python mocking mistake: patching the module where a function is **defined**
instead of the module where it is **imported and called**. Python binds the name at import time in
the *importing* module's namespace; patching the origin does not touch that binding.

```python
# billing/gateway.py
def charge(amount): ...

# orders/service.py
from billing.gateway import charge     # `charge` is now a name in orders.service's namespace

def process_order(order):
    charge(order.total)

# BROKEN — patches billing.gateway.charge; orders.service already holds its own
# reference to the original function object, so process_order never sees the patch.
def test_process_order_broken(mocker):
    mocker.patch("billing.gateway.charge")
    process_order(order)   # calls the REAL charge()

# FIXED — patch the name where process_order looks it up.
def test_process_order_fixed(mocker):
    mock_charge = mocker.patch("orders.service.charge")
    process_order(order)
    mock_charge.assert_called_once_with(order.total)
```

If `orders/service.py` instead did `import billing.gateway` and called
`billing.gateway.charge(...)`, patching `billing.gateway.charge` *would* be correct — the call
site looks the name up on the module object at call time. The rule is always "where is the name
looked up," which import style determines.

### `autospec` and `patch.object`

A bare `MagicMock` accepts any call shape, hiding a signature change in the real code.
`create_autospec` (or `patch(..., autospec=True)`) introspects the real object and raises
`TypeError` on a call the real signature would reject — default to it for anything patched from
your own codebase:

```python
from orders import service

def test_process_order(mocker):
    # patch.object patches an attribute on an already-imported object, not a dotted
    # string path — useful when the target is already bound to a variable in scope.
    mock_charge = mocker.patch.object(service, "charge", autospec=True)
    service.process_order(order)   # raises TypeError here if charge()'s signature drifted
    mock_charge.assert_called_once()
```

### The `assert_called_once` Footgun

Typing `mock.assert_called_once` **without** `_with` does not call the real assertion — on
`Mock`/`MagicMock`, any unrecognized attribute returns a new child Mock rather than raising
`AttributeError`, so the line silently does nothing. The test passes even if the mock was never
called.

```python
spy.assert_called_once      # BUG: no parens, no `_with` — creates and discards a Mock, asserts nothing
spy.assert_called_once()    # correct: verifies call count == 1
spy.assert_called_once_with(order.total)   # correct: count == 1 AND args
```

`create_autospec` closes this hole too — an autospecced mock restricts attributes to what the real
object exposes, so the typo raises `AttributeError` instead of silently passing.

> For the full Dummy/Stub/Spy/Mock/Fake taxonomy and don't-mock-what-you-don't-own, see [../test-doubles-and-mocking.md](../test-doubles-and-mocking.md).

## Fakes Over Mocks

Duck typing makes a hand-written Fake nearly free — no interface declaration, just an object with
the same methods and plausible behavior:

```python
class FakeEmailSender:
    def __init__(self):
        self.sent = []

    def send(self, to, subject, body):
        self.sent.append((to, subject, body))

def test_signup_sends_welcome_email():
    fake_mailer = FakeEmailSender()
    signup(email="a@example.com", mailer=fake_mailer)
    assert fake_mailer.sent == [("a@example.com", "Welcome", ANY)]
```

Once a collaborator is stubbed/mocked in more than two or three tests, repeated `mocker.patch`
setup is itself a maintenance burden — a shared Fake is one implementation to fix when the
interface changes, instead of N mock configurations.

## Factories: factory_boy

```python
import factory

class UserFactory(factory.Factory):
    class Meta:
        model = User

    email = factory.Sequence(lambda n: f"user{n}@example.com")
    display_name = factory.LazyAttribute(lambda o: o.email.split("@")[0])
    profile = factory.SubFactory("factories.ProfileFactory")

    class Params:
        pro = factory.Trait(plan="pro", seat_limit=25)   # composable named variant

    @factory.post_generation
    def teams(self, create, extracted, **kwargs):
        if create and extracted:
            self.teams.set(extracted)   # runs after the instance has a saved PK
```

| Call | Behavior |
|------|----------|
| `UserFactory.build()` | In memory only, no persistence — fast, pure-logic tests |
| `UserFactory.create()` | Instantiates and persists via the ORM — DB-integration tests |
| `UserFactory.build_batch(5)` | Five in-memory instances, sequence values advancing |
| `UserFactory(pro=True)` | Applies the `pro` Trait — a named, composable variant instead of ad hoc overrides |

`Sequence` guarantees uniqueness (avoids unique-constraint collisions); `LazyAttribute` derives one
field from another at build time; `SubFactory` wires a related object's factory in.

> For the general factory/builder/object-mother design space, see [../fixture-framework-design.md](../fixture-framework-design.md).

## Database Testing

**Transactional rollback per test** is the standard pattern: wrap each test in a transaction, roll
it back at teardown, so tests never see each other's writes and need no per-test cleanup.

**pytest-django**: `@pytest.mark.django_db` (or the `db` fixture) wraps the test in a transaction
and rolls back automatically. The escape hatch, `transactional_db`
(`@pytest.mark.django_db(transaction=True)`), runs a *real* committed transaction — required when
the code under test opens its own transactions, uses `on_commit` hooks, or spans connections (a
Celery task queried from a separate worker). Cost: no automatic rollback (clean up your own data)
and it disables the `TestCase` savepoint speed trick — markedly slower. Reach for it only when a
real commit boundary is what's under test.

**SQLAlchemy**: open the outer transaction, bind the session to that connection, and nest a
`SAVEPOINT` inside it (re-opened via an `after_transaction_end` listener each time the code under
test calls `commit()`) so production code can commit freely while the test's outer rollback still
discards everything at teardown.

**Test against the same engine as production.** SQLite-for-speed while production runs Postgres
will pass tests that fail in prod — JSON operators, `ON CONFLICT`, case sensitivity, and constraint
enforcement differ across engines. Use the real engine (a disposable container, `testcontainers`)
for anything exercising real queries; reserve SQLite-in-memory for pure ORM-mapping smoke tests.
Same instinct as "stub at the boundary, contract-test the real thing" — a mocked DB is a stub; only
the real engine is trustworthy for query correctness.

## Async Testing

`pytest-asyncio` runs `async def test_...` functions in two modes:

```ini
[pytest]
asyncio_mode = auto    # every async test runs automatically
# vs strict (default): requires @pytest.mark.asyncio per test
```

`strict` is the safer default for a large codebase — a forgotten marker fails loudly instead of
silently running as an unscheduled coroutine.

Event-loop scope is the sharpest pitfall: by default every async test gets its own **function**-scoped
event loop, so a `session`/`module`-scoped async fixture will bind to a loop that no longer exists
once test-level loops rotate. Pin the scope explicitly (older versions: override the `event_loop`
fixture at the desired scope; newer versions: pass `loop_scope=` directly) whenever an async fixture
needs to outlive a single test. Testing an async context manager needs `async with` in the test
body itself, same as production code — there is no separate async-CM test helper.

**anyio** is the alternative: its plugin runs the same async test against multiple backends
(asyncio, trio) via a fixture parameter — valuable when a library must support both.

## Property-Based Testing: Hypothesis

```python
from hypothesis import given, assume, example, settings
from hypothesis import strategies as st

@given(st.lists(st.integers()))
def test_sort_is_idempotent(xs):
    assert sorted(sorted(xs)) == sorted(xs)

@given(st.integers(min_value=1), st.integers(min_value=1))
@example(a=1, b=1)   # pin a known-tricky or previously-regressed case explicitly
def test_gcd_divides_both(a, b):
    g = gcd(a, b)
    assert a % g == 0 and b % g == 0
```

Strategies compose: `st.lists(...)`, `st.one_of(...)`, `st.builds(User, email=st.emails())`,
`.map()`/`.filter()`. Prefer a strategy that can only produce valid inputs over generating broadly
and discarding with `assume(condition)` — heavy filtering slows the search and can trip
`FailedHealthCheck`.

`@example(...)` pins a specific regression case independent of what the search finds — add one
whenever a bug is fixed. Hypothesis's **example database** (`.hypothesis/examples/` or similar)
caches past failures locally and **must be gitignored**; `@example(...)` cases live in source and
**must not** be — they're the durable, shared record, unlike the local cache. `@settings(deadline=None)`
(or a longer deadline) is often necessary in CI, whose per-example timing is noisier than a quiet
laptop — don't disable deadlines globally, a genuinely slow function should still be caught.

`RuleBasedStateMachine` extends property-based testing to stateful sequences: subclass it, define
`@rule`-decorated methods (each a possible action against both the real system and a simple model),
and `@invariant`-decorated checks that must hold after every step. Hypothesis generates and shrinks
failing action sequences down to the minimal reproducing steps; `SomeMachine.TestCase` is what
pytest collects and runs.

> For strategy design, shrinking, oracles, and metamorphic properties in depth, see [../property-based-testing.md](../property-based-testing.md).
> For model-based/stateful test design beyond Hypothesis's state machine, see [../model-based-testing.md](../model-based-testing.md).

## Mutation Testing: mutmut and cosmic-ray

```bash
mutmut run --paths-to-mutate=src/billing/     # mutate one high-risk module, not the whole repo
mutmut results
mutmut show 42
```

Runtime scales with `(mutants) x (suite runtime)` — mutating the whole codebase every CI run is
rarely viable. Run it incrementally, scoped to files changed in a PR or the highest-risk module
during a rehab, not as an every-commit gate. `cosmic-ray` is more configurable (pluggable
operators, distributed execution) at the cost of more setup — reach for it when mutmut's operator
set or single-machine model is the limiting factor.

> For mutation operators, equivalent mutants, and incremental CI strategy in depth, see [../defect-seeding-and-mutation-testing.md](../defect-seeding-and-mutation-testing.md).

## Coverage: coverage.py

```ini
[tool.coverage.run]
branch = true
source = ["src"]

[tool.coverage.report]
fail_under = 80
exclude_lines = ["pragma: no cover", "if TYPE_CHECKING:"]
```

```bash
pytest --cov=src --cov-branch --cov-report=term-missing --cov-fail-under=80
```

`branch = true` is not optional — line coverage credits a line executed even if only one side of
its branch ran. `# pragma: no cover` excludes a line from the denominator; use it sparingly, never
to hide something merely inconvenient to test. `--cov-fail-under` is a **ratchet**, not a target:
set it at the current number so it can only go up — an aspirational number the suite doesn't meet
just trains the team to ignore red CI.

> For why line/branch coverage cannot answer "did the suite verify anything," see [../coverage-and-adequacy.md](../coverage-and-adequacy.md).

## Useful Plugins

| Plugin | Purpose | Watch out for |
|--------|---------|----------------|
| **pytest-xdist** | Parallel execution (`-n auto`) | `session`/`module` fixtures rebuild *per worker process* — "run once" silently breaks under `-n` |
| **pytest-randomly** | Randomizes test/case order every run | Surfaces order dependence, doesn't hide it — a random-order-only failure is a real shared-state bug |
| **pytest-timeout** | Kills a hung test after N seconds | Set per-marker for legitimately slow tests, not one global timeout |
| **pytest-mock** | `mocker` fixture wrapping `unittest.mock`, auto-undo | Same patch-target rule applies |
| **pytest-cov** | coverage.py integration | `--cov-context=test` attributes coverage per test — useful for hunting collateral coverage |
| **pytest-benchmark** | Micro-benchmarking with statistical comparison | Not a load-testing tool — see [../performance-and-load-testing.md](../performance-and-load-testing.md) |
| **freezegun** / **time-machine** | Freeze/travel the clock | `time-machine` is faster (C-level) — prefer for new code, check compatibility before migrating |
| **responses** / **respx** | Mock `requests`/`httpx` at the transport layer | Scope mocks to the test — a leaked mock hides real network calls elsewhere |
| **vcrpy** | Record real HTTP once, replay as "cassettes" | Cassettes rot silently when the API's shape changes — re-record on a schedule |

## Fuzzing: atheris

`atheris` is coverage-guided fuzzing (libFuzzer under the hood) for Python — most valuable at
parser/decoder/deserializer boundaries where untrusted bytes reach your code directly:

```python
import atheris

def TestOneInput(data):
    fdp = atheris.FuzzedDataProvider(data)
    try:
        parse_config(fdp.ConsumeUnicode(256))
    except ConfigError:
        pass   # expected, well-typed failure — not a crash

atheris.Setup(sys.argv, TestOneInput)
atheris.Fuzz()
```

Only exceptions the target isn't designed to raise (segfaults, uncaught `AssertionError`,
unbounded memory/recursion) count as findings — catch the target's documented error types, or
every malformed input "crashes" the fuzzer trivially.

> For corpus management, sanitizers, and crash triage in depth, see [../fuzz-testing.md](../fuzz-testing.md).

## Common Python Test Smells

| Smell | What it looks like | Why it bites |
|-------|--------------------|--------------|
| Patching the wrong path | `patch("billing.gateway.charge")` when the caller did `from billing.gateway import charge` | Test passes green while asserting nothing — the real function still runs |
| `autouse` hidden coupling | A fixture two directories up silently seeds data every test reads | Mystery Guest — failures give no local clue why a value changed |
| Session-scoped mutable fixture | A `session`-scoped dict/DB row one test mutates | Erratic Test — pass/fail depends on run order, invisible in the diff |
| Dict/set iteration order dependence | Asserting on dict/set iteration order | Passes where insertion order holds, fails elsewhere or under `pytest-randomly` |
| Bare `assert` on complex objects | `assert result == expected` on large dataclasses/dicts | Assertion rewriting mitigates `==` well; custom equality still needs a message |
| Mutable default argument in a factory | `def make_order(items=[]): ...` | The same list is reused and accumulates across calls — worse across many tests |

pytest's **assertion rewriting** already prints a diff for plain `assert result == expected` —
reserve explicit `assert x, "message"` for multi-condition asserts or comparisons the auto-diff
doesn't clarify.

## Symptom → Cause → Fix

| Symptom | Likely cause | Fix |
|---------|-------------|-----|
| Mock never gets called; real code runs | Patched the definition site, not the call site | Patch `module_that_calls.name`, not `module_that_defines.name` |
| `assert_called_once` always "passes," even on a bug | Missing `_with`, silently returns a child Mock | Use `assert_called_once_with(...)`; prefer `autospec=True` |
| Test flakes only under `-n auto` | `session`/`module` fixture assumed single-process, rebuilds per worker | Scope fixture correctly per worker, or move state to `function` scope |
| Test flakes only under `pytest-randomly` | Shared mutable fixture or global state leaking across tests | Isolate to `function` scope; find and reset the shared state |
| Async fixture "loop is closed" error | `session`/`module`-scoped async fixture on a `function`-scoped loop | Pin `event_loop`/`loop_scope` to match the fixture's scope |
| Hypothesis test slow or `FailedHealthCheck` | `assume()` discarding too many generated values | Build a strategy that only generates valid inputs |
| Coverage stuck below target despite new tests | New tests hit lines but not both sides of a branch | Turn on `branch = true` / `--cov-branch` |
| DB test passes locally, fails in CI (or vice versa) | Suite runs against SQLite, prod runs PostgreSQL | Run integration-level DB tests against the production engine, via container |
| Regression bug re-appears after being "fixed" | Fix verified only by the random run that found it, no pinned case | Add `@example(...)` with the exact failing input; commit it |

> For the general test-double taxonomy and don't-mock-what-you-don't-own, see [../test-doubles-and-mocking.md](../test-doubles-and-mocking.md).
> For fixture strategy tradeoffs beyond pytest specifics, see [../fixture-management.md](../fixture-management.md).
> For authoring a factory/builder framework from scratch, see [../fixture-framework-design.md](../fixture-framework-design.md).
> For coverage criteria and why they lie, see [../coverage-and-adequacy.md](../coverage-and-adequacy.md).
> For flake root causes and structural fixes, see [../flaky-tests-and-determinism.md](../flaky-tests-and-determinism.md).
