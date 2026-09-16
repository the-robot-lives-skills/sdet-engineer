# Fixture Framework Design

How to author the factory/fixture layer an entire team will build tests on: the verb API, trait composition, sequences under parallelism, association strategies, determinism, hooks, and the seeding boundary. Read this when you are creating a test-data layer from scratch, when an existing one has become the suite's bottleneck, or when factories have started producing unreproducible failures. This file is about *building* the layer; using one well is covered separately.

> For choosing and using fixtures in tests, see [fixture-management.md](fixture-management.md).
> For the smells a bad factory layer produces (General Fixture, Obscure Test, Slow Test), see [test-smells-and-refactorings.md](test-smells-and-refactorings.md).
> For unseeded randomness as a flake source, see [flaky-tests-and-determinism.md](flaky-tests-and-determinism.md).
> For how factory cost shows up in shard wall-clock, see [ci-test-orchestration.md](ci-test-orchestration.md).
> For the four-phase test the API must serve, see [xunit-test-patterns.md](xunit-test-patterns.md).

## Design Goals, in Priority Order

1. **The call site names only what matters.** Everything else is a default. This is the Minimal Fixture Principle expressed as an API constraint.
2. **Persistence is explicit at the call site.** A reader must be able to tell whether a line hit the database.
3. **Every run is reproducible from its logged inputs.** No exceptions, including "just the fake name."
4. **The cheap path is the default path.** If `create` is easier to type than `build`, the suite will be slow, permanently.
5. **The layer is itself tested.** A factory layer with no test is a large body of untested code that every test depends on.

## The Four-Verb API

Conflating construction and persistence is the single most consequential API mistake in this layer, because it makes the slow choice invisible.

| Verb | Persists? | Returns | Use when |
|---|---|---|---|
| `build` | No | Unsaved entity, in memory, associations unsaved | Pure logic, validation, serialization — the majority of tests |
| `create` / `insert` | Yes | Saved entity with an id | The SUT queries the store, or a FK must resolve |
| `attributes_for` / `params_for` | No | A plain map/dict of attributes | Controller and API tests that post form params |
| `build_stubbed`-style | No | Entity with a fake id, associations stubbed, writes forbidden | Read-only tests over a graph too expensive to persist |

Pick one name for persistence and use it everywhere. `create` is the common convention (factory_bot, factory_boy, fishery); ExMachina uses `insert` for the Ecto-flavored variant. Whichever you pick, **do not offer both as aliases** — half the codebase will use each and grep becomes useless.

### Why conflation causes slow suites

When a single function both builds and saves, every test pays the database cost whether or not it needs it. The failure is invisible: no individual test looks slow, and the suite crosses from 4 minutes to 20 over a year without any single commit being at fault.

```elixir
# bad: one verb, always persists — nobody notices the 40,000 inserts
def user(attrs \\ %{}), do: Repo.insert!(%User{} |> struct(defaults() |> Map.merge(attrs)))

# good: build is free, insert is a deliberate keystroke
def build(:user, attrs \\ %{}), do: struct(%User{}, Map.merge(user_defaults(), attrs))
def insert(kind, attrs \\ %{}), do: kind |> build(attrs) |> Repo.insert!()
```

Enforce the split with a lint rule or a review check: a test that never queries the repo should not call `insert`.

### Naming and defaults

- **Factory names are entity names, singular, lowercase**: `:user`, `:order`, `:line_item`. Not `:valid_user` — validity is the default; use a trait for the invalid case.
- **Defaults must produce a persistable entity with no overrides.** `create(:order)` alone must work. If it does not, the factory is really a partial and should say so in its name.
- **Defaults must be minimal-but-valid.** Fill required fields; leave optional fields null. A factory that populates every optional field forces every test to reason about data it did not ask for, and hides "this field was never set" bugs.
- **Overrides are last-wins and shallow-merged.** Deep merge is surprising; nested structures should be built by nested factory calls.

## Traits and Variants

A **trait** is a named, composable modifier: a partial attribute set plus optional hooks, applied on top of the base factory.

```python
# factory_boy: traits as declarative Params
class UserFactory(factory.Factory):
    class Meta:
        model = User
    email  = factory.Sequence(lambda n: f"user-{n}@example.invalid")
    role   = "member"
    status = "active"

    class Params:
        admin     = factory.Trait(role="admin")
        suspended = factory.Trait(status="suspended", suspended_at=factory.LazyFunction(now))

UserFactory(admin=True, suspended=True)
```

```elixir
# hand-rolled: traits as atoms folded left-to-right, overrides applied last
def build(kind, traits \\ [], attrs \\ %{}) do
  base = defaults(kind)
  traits
  |> Enum.reduce(base, fn t, acc -> Map.merge(acc, trait(kind, t)) end)
  |> Map.merge(attrs)
  |> to_struct(kind)
end
```

**Composition rules that must be explicit in the framework:**

| Question | Answer to standardize on |
|---|---|
| Order of application | Left to right; later traits win over earlier ones |
| Explicit overrides vs traits | Explicit `attrs` always win — they are the most local statement of intent |
| Two traits setting the same field | Last one wins, silently. Consider warning in dev mode when traits collide, since a silent collision is usually an authoring error |
| Traits with hooks (post-create) | Hooks accumulate and run in trait order after the base hook |
| Mutually exclusive traits | Raise. `build(:user, [:active, :deleted])` should fail loudly, not pick one. Encode exclusivity as a declared group |

### Trait explosion is a smell

When a factory grows past roughly 8–10 traits, or when traits start encoding combinations (`:admin_suspended_eu`), the factory has become a General Fixture serving too many scenarios. Two responses:

- **Split the factory** if the variants are really different entities (`:individual_customer` vs `:business_customer` with different required fields).
- **Promote to Object Mother methods** if the variants are named business scenarios composed of several entities. The mother calls the factory with traits; it does not become another trait. See [fixture-management.md](fixture-management.md) for the Mother/Builder split.

Traits that exist only to set one obvious field (`trait :with_email_bob, email: "bob@..."`) should be deleted — the call site can pass the override.

## Sequences and Uniqueness

Unique constraints are where a naive factory layer breaks under parallelism.

A **sequence** yields a monotonically increasing value per call, used to make unique fields unique: `user-1@`, `user-2@`. Within one process this is sufficient. It fails in three situations:

1. **Parallel workers** each start their sequence at 1 against a *shared* database → duplicate key violations, appearing as random flake in whichever worker loses.
2. **Retried or resumed runs** reuse the same values against residue from the previous attempt.
3. **Multiple test processes on one machine** (a Node worker pool, `pytest-xdist`, `mix test --partitions`).

**The fix is per-run and per-worker namespacing:**

```python
# derive a namespace from the worker id and a run id; both are stable within a worker
import os, itertools
RUN    = os.environ.get("TEST_RUN_ID", "local")
WORKER = os.environ.get("PYTEST_XDIST_WORKER", "w0")
_ns    = f"{RUN}-{WORKER}"
_seq   = itertools.count(1)

def unique(prefix: str) -> str:
    return f"{prefix}-{_ns}-{next(_seq)}"

# unique("user") -> "user-ci4821-gw3-17"
```

Rules for the sequence design:

- **Namespace, do not randomize.** A random suffix makes values unique but unreproducible; a namespaced counter is both unique *and* deterministic given the run and worker id.
- **Never reset sequences between tests.** Resetting reintroduces collisions across tests within a worker and hides tests that assume `id == 1`.
- **Use the reserved TLDs** — `.invalid`, `.test`, `example.com` — for generated emails and hostnames. A factory that generates `@gmail.com` addresses will eventually cause a real email to be sent from a staging misconfiguration.
- **Keep the sequence out of the assertion.** If a test asserts on `user-ci4821-gw3-17`, the value was not anonymous. See the Minimal Fixture Principle.
- **Non-numeric unique fields** (slugs, SKUs, account numbers) each need their own sequence, not a shared one, so that a slug and an SKU with the same ordinal do not imply a relationship that does not exist.

## Referential Integrity and Association Strategies

Associations are where factory cost concentrates: `create(:line_item)` that transitively creates an order, a customer, an org, and a payment method costs five inserts to test one price calculation.

| Strategy | Behavior | Cost | Use when |
|---|---|---|---|
| **Build associated** | Parent built in memory, unsaved | Free | The SUT never queries the parent |
| **Create associated** | Parent persisted before child | One insert per level | The child has a NOT NULL FK and the test persists it |
| **Accept provided** | Use the caller's parent; only create if absent | Caller-controlled | Always — this must be supported |
| **Lazy association** | Parent created on first *access* of the attribute | Free if unused | Wide graphs where most tests touch one branch |
| **Stubbed association** | Fake id, accessor raises or returns a stub on traverse | Free | Read-only assertions over a deep graph |

**Accept-provided is mandatory**, and it is the single largest cost lever:

```javascript
// fishery: build the parent only if the caller did not supply one
const lineItemFactory = Factory.define(({ params, associations, transientParams }) => ({
  id: associations.id ?? nextId(),
  // reuse the caller's order; only fabricate when absent
  order: associations.order ?? orderFactory.build(),
  unitCents: params.unitCents ?? 1000,
  qty: params.qty ?? 1,
}));

// one order, ten items — not ten orders
const order = orderFactory.build();
const items = lineItemFactory.buildList(10, {}, { associations: { order } });
```

Without accept-provided, a test that needs ten line items on *one* order cannot express it, and authors work around it by reaching into the ORM directly — which then bypasses every default and hook the layer provides.

### Lazy associations

Defer construction until the attribute is read. This turns "create the whole graph" into "create the branch this test touched."

```python
class OrderFactory(factory.Factory):
    class Meta: model = Order
    # SubFactory is evaluated eagerly; LazyAttribute defers to build time
    customer = factory.SubFactory(CustomerFactory)
    # only computed when the attribute is actually needed
    total    = factory.LazyAttribute(lambda o: sum(li.total for li in o.line_items))
```

Laziness is not free of hazards: the cost moves to an unpredictable point, so a profiler attributes it to whichever line first touched the attribute rather than to setup. Instrument the factory entry point, not the test line, when accounting cost.

### The `build_stubbed`-style optimization and its hazards

The pattern (named after factory_bot's `build_stubbed`): return an entity with a plausible fake primary key, `persisted?`-style predicates returning true, associations stubbed, and any attempt to save raising. Cost: zero database round-trips for an arbitrarily deep graph.

Hazards, in order of how often they bite:

1. **The SUT saves something.** The raise surfaces as a confusing error far from the setup. Only use in tests you are confident are read-only.
2. **The fake id collides** with a real id created elsewhere in the same test. Allocate stub ids from a disjoint high range (e.g. starting at 2^31 - 100000) so a collision is impossible rather than unlikely.
3. **Database-level behavior is skipped**: defaults, triggers, `updated_at`, computed columns, check constraints. A test passes against a stub and fails against the real schema. This is the most dangerous case because it produces *false confidence*, not a failure.
4. **Lazy-loading an unstubbed association** raises at an arbitrary depth, and the error names the ORM, not the factory.

Rule: `build_stubbed`-style is a performance tool for large, read-only, presentation-layer tests. It is not a general substitute for `build`, and it should never be the default verb.

## Determinism

**Any value a factory generates must be reproducible from information present in the failure output.** A suite that cannot reproduce its own failures has traded debuggability for the appearance of realistic data.

| Source | Problem | Rule |
|---|---|---|
| Unseeded `Faker` | Different name each run; a failure that depended on a 30-char name is unreproducible | Seed Faker from the run seed; print the seed on every run |
| `random`/`Math.random` in defaults | Same, worse — no library-level seed hook | Route all randomness through one seeded generator the framework owns |
| `now()` / `Date.now()` in defaults | Tests fail at month boundaries, DST, or when the fixture crosses midnight mid-run | Use an injected clock; default to a fixed base instant plus an offset |
| `uuid4()` | Unique but unreproducible | Acceptable *only* if no assertion can depend on the value; prefer a seeded uuid or a sequence |
| Hash/set iteration order | Silent order dependence in generated collections | Sort explicitly when order can affect the result |

```javascript
// one seeded generator, owned by the framework, seed printed on every run
import { faker } from '@faker-js/faker';

const SEED = Number(process.env.TEST_SEED ?? Date.now() % 2**31);
faker.seed(SEED);
console.log(`test data seed: ${SEED}  (reproduce with TEST_SEED=${SEED})`);
```

Two non-negotiables:

- **The seed is printed on every run, not only on failure.** CI logs get truncated; a seed emitted only in a failure handler is often lost with the crashed process.
- **The seed is accepted from the environment** so a reported failure is one command away from reproduction.

The realism-vs-determinism debate resolves cleanly: seeded fake data is realistic *and* deterministic. Unseeded fake data buys nothing that seeding does not, and costs reproducibility. Where you genuinely want input-space exploration, use a property-based framework, which does randomization *with* shrinking and seed reporting as first-class features.

> For deliberate input-space exploration with shrinking, see [property-based-testing.md](property-based-testing.md).

## Lifecycle Hooks

Most frameworks expose four points: `before_build`, `after_build`, `before_create`, `after_create` (names vary; the semantics do not).

| Hook | Legitimate use | Hazard |
|---|---|---|
| `after_build` | Wire bidirectional in-memory associations; derive computed fields | Rarely harmful |
| `before_create` | Fill fields that need a saved parent's id | Ordering surprises when combined with traits |
| `after_create` | Create dependent child rows (`create_list(:line_item, 3, order: order)`) | **The main source of slow and flaky factories** |

`after_create` hooks that perform *side effects* — enqueuing background jobs, sending emails, firing webhooks, publishing events, warming caches, writing to a search index — are the specific failure mode to design against. Symptoms:

- The suite sends thousands of emails to a real provider from a misconfigured environment.
- A background-job assertion in an unrelated test sees jobs enqueued by a factory, not by the SUT.
- Tests get slower in proportion to entity count for no visible reason.
- A test that asserts "exactly one webhook was sent" fails because setup sent three.

**The design rules:**

1. **Factories create rows, not events.** If persisting an entity in production fires a callback, the factory should bypass or suppress it — insert directly, or run inside a suppression scope.
2. **Side-effecting infrastructure is off by default in test config** (mail delivery `:test` adapter, job queue in inline-or-noop mode, HTTP client stubbed at the boundary). The factory layer should not be the last line of defense, but it should not be the source either.
3. **`after_create` that creates children must be opt-in via a trait**, never a default: `create(:order, :with_line_items)`, not `create(:order)` silently making three items. A default that creates children makes every order test pay for line items and makes "an order with no items" inexpressible.
4. **Hooks must be idempotent and order-independent** across traits, since trait order at the call site is not something the factory author controls.

## Seeding vs Factories

Two distinct kinds of test data with different lifecycles:

| | Seed data | Factory data |
|---|---|---|
| Content | Reference/lookup: currencies, countries, roles, feature flags, plan tiers | Entities under test: users, orders, documents |
| Lifecycle | Once per database, before any test | Per test |
| Mutability | Immutable (Shared Immutable Fixture) | Freely mutable |
| Source of truth | The same data production migrations insert | The factory definitions |

**The drift problem:** seed data and production reference data diverge. A new `plan_tier` row ships in a production migration; the test seed file is not updated; tests keep passing against a stale world until a feature depends on the new tier.

Fixes, in descending order of strength:

1. **Seed from the migrations themselves.** If reference data is inserted by migrations (data migrations, not just DDL), running migrations against the test database *is* the seed. Nothing can drift.
2. **Single seed module imported by both.** Production seeding and test seeding call the same function; the test database is a migration run plus that call.
3. **Conformance test.** A single test asserts that the set of seeded lookup values equals the enum/constant the application code uses. Cheap, catches most drift, does not prevent it.

Anti-pattern: seeding *entity* data (a canonical `admin@example.com` user every test reuses). That is a Shared Mutable Fixture with a friendly name; the first test that changes the admin's role breaks the suite non-locally.

## Validating the Factory Layer Itself

The cheapest high-value test a team can add: build and create every factory and every trait, and assert each result is valid and persistable.

```python
# discovers factories via the registry; no per-factory maintenance
@pytest.mark.parametrize("name", registry.factory_names())
def test_factory_builds_and_persists(name, db):
    obj = registry.create(name)
    assert obj.pk is not None

@pytest.mark.parametrize("name,trait", registry.all_traits())
def test_trait_builds(name, trait, db):
    registry.create(name, **{trait: True})
```

What this catches, immediately and for near-zero authoring cost:

- A schema change (new NOT NULL column, new constraint) that broke a factory used by only three obscure tests
- A trait that has silently done nothing since a field rename
- A factory whose defaults no longer satisfy validations
- Circular associations that recurse until the stack overflows
- A factory whose `after_create` hook throws

Run it in the fast CI tier. It is one of the few tests whose value is highest at exactly the moment the schema changes.

**Extensions worth adding once the basic lint exists:**

- Assert a per-factory **query budget**: `create(:user)` must issue ≤ N inserts. This turns "someone added an eager association" into a failing test rather than a slow suite.
- Assert **mutual-exclusion groups** actually raise.
- Assert every factory's defaults leave optional fields null (catches the over-populating factory).

## Scaling and Cost Control

| Control | Mechanism | Threshold to start with |
|---|---|---|
| **Graph depth limit** | Count association levels during construction; raise past the limit | 3 levels |
| **Per-test create budget** | Count persisted entities per test; warn or fail past the limit | 25 creates |
| **Per-factory query budget** | Count queries inside one factory call | ≤ 3 for a leaf entity |
| **Slow-factory detection** | Timer around the factory entry point, aggregated per name, printed at suite end | Report the top 10 |
| **Regression guard** | Snapshot per-factory query counts; fail when a count increases | Any increase |

The query-count snapshot is the highest-leverage of these. Factory slowdowns are almost always caused by someone adding an association or a hook, which shows up as a query-count delta long before it shows up as a noticeable wall-clock change — and the delta names the responsible commit.

```elixir
# instrument the entry point once; every factory is measured for free
def insert(kind, traits \\ [], attrs \\ %{}) do
  {us, result} = :timer.tc(fn -> kind |> build(traits, attrs) |> Repo.insert!() end)
  :telemetry.execute([:factory, :insert], %{duration: us}, %{factory: kind})
  result
end
```

## Language-Specific Design Notes

### Elixir

ExMachina supplies `build/2`, `insert/2`, `params_for/2`, `*_list` variants, and a `Strategy` behaviour for defining custom verbs. Hand-rolling is entirely reasonable and often better: a factory is a map of defaults plus `struct/2` plus `Repo.insert!/1`, and hand-rolling gives you the entry-point instrumentation above for free.

- Traits are naturally atoms folded over a map — no macro machinery required.
- Ecto changesets are a decision point: `Repo.insert!(struct)` bypasses validations (fast, lets you build invalid data deliberately); `Repo.insert!(changeset)` runs them (catches schema drift). Offer both, default to the struct path, and cover validations in the factory-lint test.
- **Trap:** a factory that calls `Repo` from a process that has not been allowed onto the Sandbox connection fails with an ownership error. Factories called from spawned processes need the same `allow/3` treatment as the SUT. See [fixture-management.md](fixture-management.md).
- Associations: prefer accepting a provided struct and using `Ecto.build_assoc/3` over letting the factory create parents.

### Python

factory_boy is the mature option and its vocabulary maps directly onto this file.

| Construct | Role |
|---|---|
| `SubFactory` | Create-associated; evaluated eagerly at build time |
| `SelfAttribute` / `LazyAttribute` | Derive a field from other fields; defers computation |
| `Sequence` / `LazyFunction` | Unique values; `LazyFunction` for a callable with no ordinal |
| `Params` + `Trait` | Declarative composable traits |
| `post_generation` | The `after_create` hook — where side-effect hazards live |
| `Meta.strategy` | Switch the default between `BUILD_STRATEGY` and `CREATE_STRATEGY` |

- **Trap:** `post_generation` receives a `create` flag; a hook that ignores it will attempt database writes during `build()`. Always branch on it.
- **Trap:** `SubFactory` is eager. Deep graphs need `LazyAttribute` or accept-provided to stay cheap.
- Wire the sequence namespace to `PYTEST_XDIST_WORKER` as shown above; the default per-process counter collides under `-n auto`.

### JS / TS

fishery is the typed option; a plain typed builder is often enough and has no dependency.

```typescript
type Overrides<T> = Partial<T>;
const make = <T>(defaults: () => T) => (o: Overrides<T> = {}): T => ({ ...defaults(), ...o });

export const aUser = make<User>(() => ({
  id: nextId(), email: unique('user') + '@example.invalid', role: 'member', status: 'active',
}));
```

- `defaults` must be a **function**, not an object literal. An object literal is evaluated once at module load and shared by reference across every test — arrays and nested objects in it become a contamination channel.
- Typed overrides (`Partial<T>`) give compile-time protection against typo'd field names, which is the main advantage over the dynamic-language equivalents.
- fishery's `associations` parameter is the accept-provided mechanism; use it rather than passing parents through `params`.
- **Trap:** `structuredClone`/spread is shallow. Nested defaults still share references unless the defaults function constructs them fresh.

### C / C++

No GC changes the shape of the problem: the framework's job shifts from "produce a valid object" to "produce a valid object *and* own its lifetime."

```c
/* arena: one allocation region per test; teardown is a single pointer reset */
typedef struct { char *base; size_t used, cap; } Arena;

static Arena  test_arena;
static Order *order_fixture(Arena *a) {
    Order *o = arena_alloc(a, sizeof *o);
    *o = (Order){ .id = next_id(), .qty = 1, .unit_cents = 1000 };
    return o;                       /* no free() — the arena owns it */
}

void setUp(void)    { arena_reset(&test_arena); }   /* clean-before */
void tearDown(void) { /* nothing to free */ }
```

- **Arena allocation is the right default.** Individual `free()` calls in teardown are error-prone and do not run on a crashed test; an arena reset in `setUp` is one instruction and is crash-proof.
- **Traits become option structs**, since there is no keyword-argument mechanism: `order_fixture(a, (OrderOpts){ .qty = 3 })` with designated initializers giving the defaults-plus-overrides shape.
- Run the factory lint under ASan and LSan. In C the lint's value is not only "does it build" but "does it leak" — and a leaking factory leaks once per test.
- C++ can use builders returning values with move semantics, which removes the ownership question; the arena pattern remains preferable when fixtures form graphs with internal pointers.

> For per-stack framework detail beyond the factory layer, see [stacks/elixir-exunit.md](stacks/elixir-exunit.md), [stacks/js-ts.md](stacks/js-ts.md), [stacks/python-pytest.md](stacks/python-pytest.md), and [stacks/c-cpp-unity.md](stacks/c-cpp-unity.md).

## Worked Example: Multi-Tenant SaaS Factory Layer

Schema: `org → user → project → item`. Every entity carries `org_id`. The dominant correctness concern is **tenant isolation**: a factory that quietly creates a second org is how cross-tenant bugs slip through tests that appear to cover them.

### The API

```python
# Verbs
build(:org)                        # unsaved
create(:org)                       # persisted
attributes_for(:project)           # params dict for a controller test

# Traits
create(:org, :on_trial)            # plan=trial, trial_ends_at=+14d
create(:org, :suspended)           # billing_status=suspended
create(:user, :owner)              # role=owner
create(:user, :readonly)           # role=viewer
create(:project, :archived)        # archived_at set
create(:item, :with_attachments)   # opt-in child creation, never default

# Tenant scoping — one required transient parameter on every non-org factory
create(:project, org=org)          # explicit tenant
```

### The tenant-isolation concern

Make `org` a **required transient parameter** on every non-org factory rather than something the factory will fabricate:

```python
class ProjectFactory(factory.Factory):
    class Meta:
        model = Project
    class Params:
        org = None                              # transient, required

    name   = factory.Sequence(lambda n: f"project-{n}")
    org_id = factory.LazyAttribute(lambda p: _require_org(p.org).id)
    owner  = factory.LazyAttribute(lambda p: UserFactory(org=p.org, role="owner"))

def _require_org(org):
    if org is None:
        raise ValueError("ProjectFactory requires org=; fabricating one hides cross-tenant bugs")
    return org
```

Why this is worth the friction: with an auto-created org, an authorization test reads as

```python
def test_user_cannot_see_other_orgs_project():
    user    = create(:user)        # org A, silently
    project = create(:project)     # org B, silently
    assert not can_view(user, project)
```

— which passes for a reason the test never states and would keep passing if the SUT's check were deleted and replaced by an unrelated one. Requiring the org forces the test to name both tenants, so the *scenario* is visible:

```python
def test_user_cannot_see_other_orgs_project():
    acme, initech = create(:org), create(:org)
    user    = create(:user,    org=acme)
    project = create(:project, org=initech)
    assert not can_view(user, project)
```

### Cost shape

| Call | Inserts | Notes |
|---|---|---|
| `build(:item, project=p)` | 0 | The default for logic tests |
| `create(:item, project=p)` | 1 | Reuses the provided project and its org |
| `create(:item)` | — | Raises: no project, no org. Deliberate |
| `create(:project, org=o)` | 2 | Project + its owner user |
| `create(:item, :with_attachments, project=p)` | 4 | Opt-in trait; three attachment rows |

The accept-provided rule keeps a ten-item test at eleven inserts (one project, ten items) rather than forty.

### Factory lint for this schema

```python
ORG_SCOPED = ["user", "project", "item"]

def test_org_scoped_factories_require_org(db):
    for name in ORG_SCOPED:
        with pytest.raises(ValueError, match="requires org="):
            registry.create(name)

def test_no_factory_creates_a_second_org(db):
    org = registry.create("org")
    before = Org.objects.count()
    for name in ORG_SCOPED:
        registry.create(name, org=org)
    assert Org.objects.count() == before, "a factory fabricated an org; tenant scoping is leaking"
```

The second test is the one that matters. It is three lines, and it prevents an entire class of silently-passing authorization tests.

## Review Checklist for a Factory Layer

- [ ] Build and persist are separate verbs; only one name is used for each
- [ ] `create(:x)` with no arguments produces a valid, persistable entity for every factory
- [ ] Defaults are minimal-but-valid; optional fields are left null
- [ ] Anonymous generated values are visibly anonymous and use reserved domains/TLDs
- [ ] Every factory accepts provided associations rather than always fabricating them
- [ ] Sequences are namespaced by run and worker; no sequence resets between tests
- [ ] All randomness flows through one seeded generator; the seed is printed every run and settable from the environment
- [ ] No `after_create` hook performs a side effect (mail, jobs, webhooks, index writes)
- [ ] Child-record creation is opt-in via a trait, never a default
- [ ] Traits have a defined precedence order; mutually exclusive traits raise
- [ ] Reference/seed data comes from migrations or a shared module, not a divergent test seed file
- [ ] A factory-lint test builds and creates every factory and every trait
- [ ] Per-factory query counts are snapshotted and regressions fail CI
- [ ] In multi-tenant schemas, the tenant is a required parameter, and a test proves no factory fabricates one
