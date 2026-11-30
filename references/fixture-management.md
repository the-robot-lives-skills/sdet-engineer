# Fixture Management

How to choose, build, and tear down the state a test needs — the strategies, their isolation guarantees and costs, and the specific ways each fails when misapplied. Read this when setup is slow, when tests pass alone and fail together, when a test's meaning lives in a file it does not name, or when you are deciding between transaction rollback and truncation for a database suite. This file is about *using* fixtures well; authoring the factory layer itself is a separate discipline.

> For designing the factory/builder API your team will consume, see [fixture-framework-design.md](fixture-framework-design.md).
> For the named smells fixtures cause (General Fixture, Mystery Guest, Interacting Tests), see [test-smells-and-refactorings.md](test-smells-and-refactorings.md).
> For the four-phase test structure fixtures serve, see [xunit-test-patterns.md](xunit-test-patterns.md).
> For flake caused by contamination and ordering, see [flaky-tests-and-determinism.md](flaky-tests-and-determinism.md).
> For sharding, parallelism, and where fixture cost shows up in wall-clock, see [ci-test-orchestration.md](ci-test-orchestration.md).

## Vocabulary

A **fixture** is everything the SUT needs to exist before the exercise phase: objects, database rows, files, processes, environment. Meszaros splits the design space along two axes — *freshness* (built per test vs reused) and *persistence* (in-memory vs outliving the test process). The five strategies below are the useful combinations.

**Setup** is how the fixture gets built. **Teardown** is how it gets destroyed. These are independent choices: a persistent fresh fixture built inline can still be torn down automatically.

## The Five Fixture Strategies

The SKILL.md table gives the selection rule. This is the failure analysis.

### Transient Fresh Fixture

Built in-process per test, discarded by garbage collection or scope exit.

| Property | Value |
|---|---|
| Isolation guarantee | Total — no other test can observe or mutate it |
| Cost | Construction cost × test count; zero teardown |
| Teardown obligation | None (GC handles it) |
| Fails when | The object graph is expensive to construct (deep factories, heavy parsing, crypto keygen), turning a 2ms test into a 200ms test |

This is the default and should stay the default. `build(:invoice, total: 100)` with no database write is a transient fresh fixture. The moment you find yourself hoisting one to module scope "because it's slow," measure first — construction is usually not the cost. See *Fixture Cost Accounting* below.

### Persistent Fresh Fixture

Written to a durable store (DB, filesystem, message broker) per test, then removed.

| Property | Value |
|---|---|
| Isolation guarantee | Good, *contingent on teardown actually running* |
| Cost | Round-trips to the store; teardown cost; often dominates suite runtime |
| Teardown obligation | Mandatory. Transaction rollback, truncation, or explicit deletes |
| Fails when | Teardown is skipped (crash, SIGKILL, `--fail-fast`) leaving residue that breaks the *next* run — an Unrepeatable Test |

The single most important design decision here is *how* teardown happens. Explicit per-test `DELETE` statements are the worst option: slow, order-sensitive against foreign keys, and silently incomplete when a test creates a row through a path the test author forgot. Prefer a mechanism that is blind to what was created — transaction rollback or truncation.

### Shared Immutable Fixture

Built once per suite (or per run) and read by many tests.

| Property | Value |
|---|---|
| Isolation guarantee | Safe **only if genuinely immutable at runtime** |
| Cost | Amortized to near zero |
| Teardown obligation | Once, at suite end — or never, if it is idempotent seed data |
| Fails when | "Immutable" turns out to be aspirational: one test updates the shared country record, and 40 unrelated tests fail three months later in a different order |

Enforce immutability structurally, not by convention. Options, in descending strength: a read-only database role for the shared connection; frozen/immutable value objects in-process; a checksum assertion in a suite-level teardown that fails the *run* if shared data changed. The last one is cheap and catches the violation at its source rather than at the victim.

```elixir
# suite-level guard: shared reference data must be unchanged at the end
setup_all do
  before = Repo.aggregate(Country, :count) |> then(&{&1, checksum_countries()})
  on_exit(fn ->
    assert before == {Repo.aggregate(Country, :count), checksum_countries()},
           "shared immutable fixture was mutated during this run"
  end)
end
```

### Shared Mutable Fixture

Reused *and* written to. Meszaros names the resulting smell **Interacting Tests**; the failure is not hypothetical.

Use it essentially never. The two legitimate cases:

1. **Genuinely serial, genuinely expensive external resources** — one licensed simulator process, one hardware device. Mitigate with an explicit lock, per-test reset-to-known-state at *setup* (not teardown), and a hard rule that these tests never run async.
2. **Append-only shared logs** where tests assert only on their own tagged entries.

Everything else that looks like a case for shared mutable state is actually a case for a cheaper fresh fixture.

### Lazy Fixture

Constructed on first access, cached for the scope that requested it.

| Property | Value |
|---|---|
| Isolation guarantee | Inherits from the underlying strategy; the laziness itself is neutral |
| Cost | Paid only by tests that touch it |
| Teardown obligation | Only if it was actually built |
| Fails when | The cache key is wrong (two tests share a lazily-built object they each mutate), or when laziness hides ordering: the *first* test to request it pays the cost and gets blamed for being slow |

Lazy is the right default for expensive fixtures used by a minority of tests — a Kafka container, a headless browser, a compiled WASM module. pytest's function-argument fixtures are lazy by construction; ExUnit's `setup` is eager, so laziness must be hand-rolled by returning a thunk.

```python
# pytest: lazy by construction — only tests that name `kafka` pay for it
@pytest.fixture(scope="session")
def kafka():
    with KafkaContainer() as c:
        yield c            # teardown runs on scope exit, even on failure
```

## Setup Patterns

| Pattern | Where the setup code lives | Best for | Primary risk |
|---|---|---|---|
| **Inline Setup** | In the test body | Small fixtures; tests whose data *is* the point | Duplication across tests |
| **Delegated Setup** | A helper the test calls explicitly | Medium fixtures; keeps the call site visible | Helper accretes parameters until it is a General Fixture |
| **Implicit Setup** | A `setUp`/`beforeEach`/`setup` hook | Fixtures every test in the file needs identically | **Mystery Guest** — the test no longer states what it depends on |
| **Creation Method** | A named function per meaningful variant (`create_suspended_user/0`) | Expressing intent; small number of variants | Combinatorial explosion of method names |
| **Anonymous Creation Method** | A creation method that fills every attribute with a don't-care value | Tests where identity is irrelevant | None significant — this is usually the right building block |
| **Object Mother** | A central class of named canonical fixtures (`Mother.premium_customer()`) | Domain-heavy apps with a shared vocabulary of scenarios | Becomes a God object; every team adds a variant; changing one breaks many |
| **Test Data Builder** | Fluent per-attribute overrides on a defaulted base | Wide entities with many optional fields | Verbose call sites if defaults are poor |

### Object Mother vs Test Data Builder

They solve different problems and compose well together.

**Object Mother wins** when the domain has a small set of *named business scenarios* that recur across dozens of tests and that non-authors must recognize instantly: `a_delinquent_account`, `an_eu_vat_registered_org`. The name carries domain meaning the attribute list would not. It also wins when the scenario requires a *consistent multi-entity graph* (an order with three line items, a shipment, and a partial refund) — that shape is not expressible as attribute overrides.

**Test Data Builder wins** when the entity is wide, most fields are irrelevant to most tests, and each test cares about one or two. It scales without a name for every combination and keeps the relevant field at the call site.

The synthesis: implement Object Mother methods *on top of* builders. The mother names the scenario; the builder supplies defaults; the test overrides the one field it cares about.

```python
class Mother:
    @staticmethod
    def delinquent_account(**overrides):
        return AccountBuilder().past_due(days=45).with_failed_payments(3).build(**overrides)

# test names the scenario AND the one deviation it cares about
account = Mother.delinquent_account(currency="EUR")
```

## The Minimal Fixture Principle

**A test should mention exactly the data that affects its outcome, and nothing else.** Every additional literal in the setup is a claim — implicit but real — that the value matters. When it does not, Meszaros calls it **Irrelevant Information**, and its cost is that a reader cannot tell which of the 20 fields the assertion depends on.

Before:

```python
def test_admin_can_delete_any_post():
    user = User.objects.create(
        email="admin@example.com", first_name="Ada", last_name="Lovelace",
        role="admin", timezone="UTC", locale="en-US", created_at=datetime(2020,1,1),
        marketing_opt_in=False, phone="+15555550100", address_line_1="1 Main St",
        city="Springfield", postal_code="00001", country="US", mfa_enabled=True,
        last_login_at=datetime(2024,6,1), failed_login_count=0, avatar_url=None,
        bio="", newsletter_frequency="weekly", referral_code="XYZ123",
    )
    post = Post.objects.create(author=other_user(), title="t", body="b", published=True)
    assert can_delete(user, post) is True
```

After:

```python
def test_admin_can_delete_any_post():
    admin = build(User, role="admin")          # every other field: anonymous default
    post  = build(Post)                        # authored by someone else by default
    assert can_delete(admin, post) is True
```

The `role="admin"` override is the *entire* content of the fixture, and now the test says so. Two supporting rules:

- **Anonymous values must be visibly anonymous.** A default email of `user-8412@example.invalid` reads as "don't care." A default of `john@gmail.com` reads as meaningful and invites a reader to wonder.
- **Never assert on an anonymous value.** If a test asserts `user.email == "user-8412@example.invalid"` the value was not anonymous and must be named at the call site.

## Mystery Guest Elimination

A **Mystery Guest** is a fixture the test depends on but does not show: an external CSV, a `db/seeds.exs` row, a JSON file loaded by path, a record created by a `beforeEach` three files up the inheritance chain. The reader cannot answer "why does this assertion expect 3?" without leaving the file.

Diagnosis: for each assertion, can you explain the expected value using only text visible in the test function plus one helper call? If not, you have one.

| Source | Fix |
|---|---|
| External data file (`fixtures/orders.csv`) | Move the *relevant rows* inline; keep the file only if the volume genuinely matters (then assert on aggregate properties, not row 47) |
| Shared seed data | Convert to a Shared Immutable Fixture with a documented, asserted invariant — or create the row in the test |
| Deep `beforeEach` inheritance | Flatten: replace inherited setup with an explicit Delegated Setup call in each test |
| Fixture built by a *previously run test* | This is an Interacting Test, not a Mystery Guest. Fix the isolation first |

The tension: bringing data inline can mean duplicating a 200-line JSON blob into 30 tests. The resolution is not "keep the file" — it is **bring the relevant part inline and derive the rest**:

```javascript
// Mystery Guest: what about this order makes the total 4297?
const order = JSON.parse(fs.readFileSync('fixtures/big-order.json'));
expect(total(order)).toBe(4297);

// Fixed: the file supplies bulk, the test supplies meaning
const order = withLineItems(loadOrderShape(), [
  { unitCents: 1000, qty: 4 },
  { unitCents: 99,   qty: 3 },
]);
expect(total(order)).toBe(4297);   // 4000 + 297 — derivable from what is visible
```

Better still, compute the expectation from the visible inputs rather than hard-coding it — but only when the computation in the test is not a reimplementation of the SUT (which would be *Production Logic in Test*). Summing two literals is fine; re-deriving tax rules is not.

## Database Fixtures

For persistent fixtures the mechanism, not the data, dominates cost and correctness.

| Mechanism | Per-test cost | Isolation | Breaks when |
|---|---|---|---|
| **Transaction rollback** | ~0.1–1ms | Excellent | The SUT commits, uses a second connection, spawns a process, or tests DDL |
| **Truncation** (all tables, `TRUNCATE ... CASCADE`) | 5–50ms, grows with table count | Excellent | Table count is large; identity sequences reset unexpectedly |
| **Savepoints (nested transactions)** | ~0.2ms | Good | The SUT itself uses transactions and rolls back to an outer savepoint; some drivers mis-map nested `BEGIN` |
| **Per-test schema** (`CREATE SCHEMA test_<n>`) | 20–200ms | Total, including DDL | Migration cost per schema; connection `search_path` juggling |
| **Template database** (`CREATE DATABASE x TEMPLATE y`) | 50–500ms | Total | Requires exclusive access to the template; per-*worker* not per-test |
| **Delete-what-I-made** | Varies, often slow | Poor — misses indirect writes | Almost always. Do not |

**Default: transaction rollback, one transaction per test, per connection.** Fall back to truncation for the subset of tests that genuinely commit. Use per-test schemas or template databases only for migration/DDL tests or when a suite runs against a database engine without usable nested transactions.

Sequence and identity behavior differs by mechanism and matters more than people expect: rollback does *not* reset sequences (IDs keep climbing across tests, which is good — it surfaces tests that assume `id == 1`), while `TRUNCATE ... RESTART IDENTITY` does reset them (which hides such assumptions). Prefer the mechanism that does *not* reset.

### The Async Problem

Transaction-per-test works because the test and the SUT share one connection: the SUT's writes are visible to the test's reads inside the uncommitted transaction, and nobody else sees them. It breaks the moment the SUT obtains its *own* connection — a spawned process, a background job worker, a thread pool, a second HTTP request handled by the same app.

The symptom is diagnostic: the SUT reports success, but the test's follow-up query finds nothing, or the SUT itself raises "cannot find record" for a row the test just created. Each ecosystem exposes an ownership/allowance mechanism to fix it:

| Ecosystem | Mechanism | Shape |
|---|---|---|
| Elixir/Ecto | `Ecto.Adapters.SQL.Sandbox` ownership; `allow/3` grants a specific pid the owner's connection; `:shared` mode grants all processes in the node (serial tests only) | Explicit pid registration |
| Ruby/Rails | Shared connection pool across threads for system tests | Framework-level opt-in |
| Python/Django | `TransactionTestCase` abandons rollback for truncation when other connections are involved | Escape hatch, not a fix |
| Python/SQLAlchemy | Bind the session to an outer connection with a nested transaction and re-`begin_nested` on commit events | Manual wiring |
| Node/Knex-Objection | No standard mechanism; teams usually fall back to truncation or per-worker databases | — |

```elixir
# Ecto: async-safe when the SUT spawns a process that needs the DB
setup do
  :ok = Sandbox.checkout(Repo)
  parent = self()
  # the spawned worker must be explicitly allowed onto the parent's connection
  start_supervised!({Worker, on_start: fn pid -> Sandbox.allow(Repo, parent, pid) end})
  :ok
end
```

**The rule:** `:shared` mode is a correctness sledgehammer that forbids `async: true` for that test. Use `allow/3` when you know the pid; use `:shared` only for tests you have already decided to run serially. A suite that sets `:shared` globally has given up parallelism without saying so.

> For the full Ecto Sandbox mode matrix and ExUnit `async:` interaction, see [stacks/elixir-exunit.md](stacks/elixir-exunit.md).

## Teardown Is Unreliable

Teardown code runs only when the process survives to run it. It does not run on `SIGKILL`, on a CI job cancellation, on an OOM kill, on a segfault in a native extension, on `os.exit`, or (in many runners) when the setup itself raised. Any design whose correctness depends on teardown having run is a design that fails at the worst time — the *next* run, in a way that looks like a code defect.

**Invert it: clean before, not after.**

```python
@pytest.fixture(autouse=True)
def clean_db(connection):
    truncate_all(connection)      # guarantee a known state going IN
    yield
    # optional cleanup after — for disk pressure, not correctness
```

The tradeoff is explicit: cleaning before costs the same as cleaning after, but its guarantee holds regardless of how the previous run ended. Clean-after remains useful for *resource pressure* (freeing disk, closing sockets, stopping containers) — just never for correctness.

### Automated Teardown and Resource Registries

**Automated Teardown** means the fixture layer records what it created and destroys it generically, so no test can forget. A registry is the implementation:

```javascript
// registry pattern: creation goes through here, teardown is exhaustive by construction
const created = [];
export async function track(resource, dispose) { created.push({ resource, dispose }); return resource; }

afterEach(async () => {
  // reverse order respects creation dependencies (child before parent)
  for (const { resource, dispose } of created.reverse()) {
    await dispose(resource).catch(err => console.warn('teardown leak', err));
  }
  created.length = 0;
});
```

Three rules that make registries work:

1. **Dispose in reverse creation order** — otherwise foreign keys and parent-child ownership break teardown midway.
2. **Never let a teardown failure fail the test.** A test that passed did pass; a teardown error is a separate signal. Log it, count it, fail the *run* if the count is nonzero, but do not attribute it to the test.
3. **Registries are for out-of-process resources only** — containers, temp directories, external accounts, remote fixtures. In-process objects need no registry; that is what GC is for.

## Cross-Test Contamination

The audit checklist. Every item is a channel through which one test can change another's outcome. Work down it whenever a test passes alone and fails in the suite (or vice versa).

| Channel | How to detect | Structural fix |
|---|---|---|
| **Database rows** | Run the suite in reverse order; run one file alone | Transaction rollback / truncation per test |
| **Global variables / singletons** | Grep for module-level mutable state; run tests in random order | Dependency-inject the collaborator; reset in `setup`, not `teardown` |
| **Module attributes / class attributes** | Mutation of a `dict` or `list` defined at class scope | Use a factory default (`field(default_factory=list)`), not a shared literal |
| **Caches** (in-process, Redis, ETS, memoization) | Test passes on cold cache, fails on warm | Flush in setup; or namespace the cache key per test/worker |
| **Filesystem** | Tests that write to a fixed path (`/tmp/out.json`, `./tmp`) | Per-test temp directory from the runner (`tmp_path`, `tmpdir`, `mkdtemp`) |
| **Environment variables** | `os.environ[...] = ...` without restore | Runner-provided scoped patcher (`monkeypatch.setenv`, `withEnv`), never bare assignment |
| **Working directory** | `chdir` in one test breaks relative paths in others | Never `chdir`; pass absolute paths |
| **Ports / sockets** | "Address already in use" under parallel run | Bind port 0, read the assigned port; never hard-code |
| **Time** | Passes except near midnight/DST/month-end | Inject a clock; freeze explicitly per test and restore |
| **Random seed** | Global `random.seed()` set by one test | Per-test seeded generator instance, not the global one |
| **Registered processes / named servers** | `already_started` errors under parallel run | Unique names per test, or `start_supervised!` with test-scoped lifetime |
| **Message queues / topics** | Cross-talk between concurrently running tests | Per-test topic or consumer group namespace |
| **Logger / telemetry handlers** | Duplicate handler-id errors, or one test's spans appearing in another's assertions | Attach with a unique id in setup; detach in the same scope |
| **Mock/stub state** | A stub set in test A still active in test B | Runner-scoped auto-reset (`restoreMocks`, `verify_on_exit!`) |

Two operational practices make this checklist actionable rather than theoretical:

- **Randomize test order in CI**, with the seed printed and reproducible. Order dependence you cannot see is order dependence you will hit during an unrelated refactor.
- **Run the suite with parallelism > 1 at least once per CI run**, even if the default is serial. Concurrency contamination is invisible serially.

## Fixture Cost Accounting

Fixture cost is usually concentrated: a handful of setups account for most of the suite's wall-clock. Find them before optimizing anything.

**Finding the cost:**

| Signal | How to get it |
|---|---|
| Slowest tests | `pytest --durations=25`; `mix test --slowest 25`; Jest `--verbose` with a reporter; CTest `--print-labels` timing |
| Setup vs exercise split | Instrument the fixture layer directly: wrap creation in a timer keyed by factory name, dump totals at suite end |
| Per-factory call counts | Counter in the factory entry point — `create(:user)` called 4,000 times is a finding on its own |
| Query counts per test | Query logger with a per-test counter; a test issuing 300 inserts has an object-graph problem |
| Container/process startup | Wall-clock delta around the container fixture; compare session-scope vs function-scope |

**The refactorings, matched to what the numbers say:**

| Finding | Fix |
|---|---|
| One factory called thousands of times, mostly for its `id` | Build-without-persist variant; only `create` the entities the test actually queries |
| Deep association graph created for one leaf field | Accept a provided parent; make associations lazy (see [fixture-framework-design.md](fixture-framework-design.md)) |
| Expensive fixture built in every test, used by 10% | Make it lazy, or move to a narrower file where the 10% live |
| Session-scoped container rebuilt per worker | Share one container across workers with per-worker schemas/namespaces |
| Truncation dominates | Switch the committing tests to transaction rollback; truncate only the tables actually touched |
| Password hashing in the user factory | Use a test-only cheap KDF cost factor; keep one test that exercises the real cost |
| Migrations run per test run | Cache a migrated template DB; recreate only when the migration checksum changes |

The last two are frequently the largest single wins in a mature suite and are almost never where people look first.

## Per-Stack Idioms

### Elixir — Ecto SQL Sandbox

```elixir
# test_helper.exs
Ecto.Adapters.SQL.Sandbox.mode(MyApp.Repo, :manual)   # never :shared globally

# DataCase
setup tags do
  pid = Sandbox.start_owner!(MyApp.Repo, shared: not tags[:async])
  on_exit(fn -> Sandbox.stop_owner(pid) end)
  :ok
end
```

- `:manual` + per-test checkout is the async-safe default; `shared: not tags[:async]` is the idiom that lets a single case template serve both async and serial tests.
- `Sandbox.allow/3` for known pids; `start_supervised!` gives test-scoped process lifetime and automatic shutdown ordering.
- **Trap:** `async: true` on a test that touches a globally-registered process, an ETS table with a fixed name, or `Application.put_env` is unsafe regardless of the Sandbox. The Sandbox isolates the database and nothing else.

### Python — pytest scopes and `yield`

```python
@pytest.fixture(scope="function")
def order(db, customer):
    o = OrderFactory(customer=customer)
    yield o                       # teardown after yield; runs even if the test fails
    # no explicit delete — `db` fixture rolls back
```

- Scopes: `function` (default, safest) → `class` → `module` → `package` → `session`. Widening a scope is a deliberate isolation trade, not a performance freebie.
- **Trap:** a `session`-scoped fixture that depends on a `function`-scoped one is a `ScopeMismatch` error; the reverse (function depending on session) is allowed and is where shared-mutable bugs enter.
- **Trap:** `yield` teardown does *not* run if the fixture raised before the `yield`. Anything acquired before a fallible step needs its own `try/finally` or its own fixture.
- `monkeypatch` (function-scoped only) auto-restores env vars, attributes, and `sys.path`; bare `os.environ[...] = ...` does not.
- `tmp_path` gives a per-test directory the runner cleans up on a retention policy — use it instead of `/tmp` literals.

### JS/TS — setup files and `beforeEach`

```javascript
// vitest.config.ts / jest.config.js
export default { test: { setupFiles: ['./test/setup.ts'], restoreMocks: true, clearMocks: true } };
```

- `setupFiles` run once per *worker*; `setupFilesAfterEach`-style hooks run per test file. Putting DB connections in the former and per-test state in the latter is the split that works.
- **Trap:** `beforeEach` registered at module top level in a shared import applies to *every* file that imports it, invisibly. That is a Mystery Guest with extra steps.
- **Trap:** async `beforeEach` whose promise is not awaited (a missing `return`/`await`) silently races the test.
- **Trap:** module-level `const` in a helper file is shared across all tests in the worker. `let cache = {}` in a helper is a contamination channel; reset it in a hook or make it a function-scoped factory.
- `restoreMocks: true` is not optional in a suite that uses `vi.spyOn`/`jest.spyOn`.

### C — `setUp`/`tearDown` with Unity/Ceedling

```c
static Order *order;                 /* file-scope: the fixture */

void setUp(void)    { order = order_create(); }        /* runs before each test */
void tearDown(void) { order_destroy(order); order = NULL; }
```

- Unity calls `setUp`/`tearDown` around every test in the file. There is no per-suite hook in Unity itself; Ceedling adds `suiteSetUp`/`suiteTearDown`.
- **No GC means teardown is correctness, not hygiene.** A leaked fixture is a leak the sanitizer will (correctly) report — run the suite under ASan/LSan so forgotten teardown fails loudly rather than accumulating.
- **Trap:** `tearDown` does not run if the test aborts via `TEST_ABORT` in some configurations, and never runs on a segfault. Prefer an arena allocator reset in `setUp` (clean-before) so a crashed test cannot poison the next.
- **Trap:** file-scope statics are shared across every test in the translation unit — the C equivalent of a shared mutable fixture. Reset every one of them in `setUp`, including the ones the current test does not use.

> For per-stack framework detail beyond fixtures, see [stacks/elixir-exunit.md](stacks/elixir-exunit.md), [stacks/js-ts.md](stacks/js-ts.md), [stacks/python-pytest.md](stacks/python-pytest.md), and [stacks/c-cpp-unity.md](stacks/c-cpp-unity.md).
> For UI-layer fixture seams (create-account, seed-entities, reset-state) that a browser test calls over HTTP, see [ui/fixture-seams.md](ui/fixture-seams.md).

## Review Checklist

Apply to any test file before approving it.

- [ ] Every value in setup either affects the assertion or is visibly anonymous
- [ ] No expected value depends on data not visible in the file (no Mystery Guest)
- [ ] Fixture strategy is the narrowest that works — no scope widened for speed without a measurement
- [ ] Correctness does not depend on teardown having run (clean-before where it matters)
- [ ] Out-of-process resources go through a registry, disposed in reverse order
- [ ] No global/singleton/module-attribute mutation without a scoped restore
- [ ] Ports bound to 0; temp files from the runner's temp fixture; no `chdir`
- [ ] If the test is async/parallel, every shared resource it touches is namespaced or owned
- [ ] Database mechanism matches what the SUT does (rollback unless the SUT commits or spawns)
