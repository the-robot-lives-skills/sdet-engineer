# Property-Based Testing

Property-based testing (PBT) replaces "for this input, expect that output" with "for all inputs satisfying P, this law holds," then has the framework hunt for counterexamples and shrink them to something a human can read. Read this file when a unit has a large or unbounded input domain, when example tests are multiplying without adding detection power, or when you have a codec, parser, data structure, scheduler, or pricing rule whose correctness is expressible as a law. The hard part is not the tooling — it is finding properties that are not restatements of the implementation, and building generators that produce structurally valid domain objects without exhausting.

> For reducing a *finite* parameter space instead of sampling an infinite one, see [combinatorial-testing-oats.md](combinatorial-testing-oats.md).
> For stateful/sequential properties driven by an explicit model, see [model-based-testing.md](model-based-testing.md).
> For coverage-guided mutation of raw bytes against untrusted input, see [fuzz-testing.md](fuzz-testing.md).
> For the seed/rerun discipline that keeps PBT out of the flake budget, see [flaky-tests-and-determinism.md](flaky-tests-and-determinism.md).

## The Mental Shift

| Example-based | Property-based |
|---|---|
| You supply input **and** expected output | You supply an input *distribution* and a *relation* the output must satisfy |
| Test count grows linearly with cases you imagine | One test covers a family; the framework picks the cases |
| Failure names the case directly | Failure names a random case; **shrinking** turns it into the minimal one |
| Oracle is a literal you wrote | Oracle is a law, a model, a second implementation, or the input itself |
| Deterministic by construction | Nondeterministic by construction — must be tamed (see [Reproducibility](#reproducibility-and-flake-risk)) |

PBT does not replace example tests. It replaces the *middle* of the pyramid's unit tier — the twenty near-identical `assert encode(decode(x)) == x` cases someone wrote by hand. Keep example tests for: known regressions, documented behaviors that read as specification, and boundaries you want visible in the file.

## Finding Properties

This is the whole game. Most PBT adoptions die here, not at the tooling. Work the catalog below in order; the first three cover perhaps 70% of real code.

### The Catalog

| # | Pattern | Shape | Typical targets |
|---|---|---|---|
| 1 | **Round-trip** | `decode(encode(x)) == x` | Serializers, codecs, parsers/printers, ORMs, URL builders |
| 2 | **Inverse operation** | `undo(do(x)) == x` | Undo stacks, migrations up/down, encryption/decryption, compress/decompress |
| 3 | **Invariant preserved** | `inv(x) ⇒ inv(f(x))` | Data structures (balance, sortedness, size), ledgers (sum conserved), caches (key set ⊆ store) |
| 4 | **Idempotence** | `f(f(x)) == f(x)` | Normalizers, sanitizers, `upsert`, dedupe, formatters, config merges, DDL migrations |
| 5 | **Commutativity / associativity** | `f(a,b)==f(b,a)`, `f(f(a,b),c)==f(a,f(b,c))` | Merge functions, CRDTs, set ops, aggregate reducers, permission unions |
| 6 | **Oracle comparison** | `fast(x) == slow(x)` | Optimized rewrite vs the naive version it replaced; cached vs uncached; SQL vs in-memory |
| 7 | **Induction on a simpler case** | `f(x ++ [e]) == step(f(x), e)` | Folds, running aggregates, incremental indexers, streaming stats |
| 8 | **Hard to prove, easy to verify** | Generate a *solution* and check it | Schedulers, packers, routers, constraint solvers, query planners |
| 9 | **Metamorphic relation** | `rel_in(x, x') ⇒ rel_out(f(x), f(x'))` | Search ranking, ML inference, pricing, geo, anything with no oracle |
| 10 | **Postcondition / model check** | `post(x, f(x))` against a tiny reference model | CRUD services, state machines (→ MBT) |

### Worked instances

**1. Round-trip** — the highest-yield first property for any codec.

```elixir
property "money round-trips through the wire format" do
  check all m <- money() do
    assert {:ok, ^m} = Money.decode(Money.encode(m))
  end
end
```
Failure modes it finds: negative zero, currency-precision truncation, unicode in currency codes, integer overflow at the boundary. Note the direction: `decode(encode(x)) == x` is safe; `encode(decode(b)) == b` is **only** valid if the format is canonical — otherwise whitespace or field order breaks it. Test the byte direction only for formats you control and have declared canonical.

**3. Invariant preserved** — the property that survives refactors best.

```python
@given(st.lists(st.integers()), st.integers())
def test_insert_preserves_sorted_and_size(xs, e):
    tree = AVL.from_iterable(xs)
    after = tree.insert(e)
    assert after.in_order() == sorted(after.in_order())   # sortedness
    assert abs(after.balance_factor()) <= 1               # AVL balance
    assert after.size == tree.size + (0 if e in tree else 1)
```

**6. Oracle comparison** — the strongest property available; use it whenever a slow reference exists. When you optimize a query into SQL, keep the list-comprehension version *in the test file* as the oracle. This is also the safest way to test a rewrite: the old implementation is the oracle for the new one, and you delete the oracle when confidence is earned.

**8. Hard to prove, easy to verify** — do not generate expected outputs; verify the produced one.

```typescript
fc.assert(fc.property(jobs(), workers(), (js, ws) => {
  const plan = schedule(js, ws);
  expect(new Set(plan.flatMap(p => p.jobIds))).toEqual(new Set(js.map(j => j.id))); // total
  for (const p of plan) expect(p.load).toBeLessThanOrEqual(p.worker.capacity);      // feasible
  for (const p of plan) for (const id of p.jobIds)
    expect(byId(js, id).skills.every(s => p.worker.skills.includes(s))).toBe(true); // legal
}));
```
You never computed the optimal schedule. You checked totality, feasibility, and legality — three properties that catch nearly every scheduler bug that matters.

**9. Metamorphic relations** — for functions with no oracle at all. You cannot say what the search score *should* be; you can say what must happen when the input changes:

| Input change | Required output change | Bug class caught |
|---|---|---|
| Duplicate a document in the corpus | Its rank must not *drop* | Broken tie-breaks, unstable sorts |
| Add an irrelevant term to the query | Top-1 result must not change | Over-eager term weighting |
| Scale all prices by 2 | Ranking by price is unchanged | Absolute-threshold leakage |
| Reorder input records | Output set identical (order may vary) | Hidden order dependence |

Metamorphic testing is the standard technique for ML, numerical, and ranking code (Chen et al., 1998; widely used in compiler testing — EMI/Csmith). It also finds order dependence in ordinary business code better than any coverage metric.

### The tautological-property failure

The single most common way PBT produces zero value:

```python
# WORTHLESS: the property is the implementation, re-typed.
@given(st.decimals(), st.decimals())
def test_total(price, tax):
    assert line_total(price, tax) == price + price * tax
```
If the implementation is `price + price * tax`, this test cannot fail for any reason except a typo you would also make in the test. Signs you have written one: the property body contains the same arithmetic, the same branch structure, or the same library call as the SUT. The fix is to move up the catalog — assert a *relation* instead (`line_total` is monotone in `price`; `line_total(p, 0) == p`; `sum(line_totals) == invoice_total`), or introduce an independent oracle.

Mutation testing is the check: a tautological property will not kill mutants in the code it "covers."

> To confirm your properties actually detect injected defects, see [defect-seeding-and-mutation-testing.md](defect-seeding-and-mutation-testing.md).

## Generator Design

A property is only as good as its generator. Coverage of the input space is the generator's job, and a bad generator silently narrows what you are testing.

### Compose, do not filter

`filter`/`assume` is the trap. Each rejection is wasted work, and frameworks abort the run when the rejection rate is high (Hypothesis raises `FailedHealthCheck` / `Unsatisfiable`; fast-check and StreamData report generation exhaustion). Rejection sampling also skews the distribution toward whatever is easy to generate.

```python
# BAD: rejection sampling. ~most candidates discarded; Hypothesis will complain.
@given(st.builds(Order, items=st.lists(item()), coupon=st.text()))
def test_x(order):
    assume(order.coupon in VALID_COUPONS and len(order.items) > 0)

# GOOD: construct only valid values.
def orders():
    return st.builds(Order,
        items=st.lists(item(), min_size=1, max_size=8),
        coupon=st.sampled_from(VALID_COUPONS))
```

Rule: **`filter` is acceptable only when it rejects a small minority (<20%) of candidates.** Anything stricter must be constructed — build the valid object, or generate a *seed* and derive the constrained fields from it.

### Bias toward edge cases

Uniform random over `int64` almost never produces `0`, `1`, `-1`, or `MAX`. Good frameworks bias for you (Hypothesis and fast-check both inject boundary values); assume nothing and add your own where the domain has edges:

```elixir
def quantity do
  StreamData.frequency([
    {5, StreamData.integer(1..1_000)},        # bulk of the distribution
    {2, StreamData.member_of([0, 1, -1])},    # arithmetic boundaries
    {1, StreamData.member_of([2_147_483_647, -2_147_483_648])}
  ])
end
```
Domain edges worth explicit weight: empty collection, single element, duplicates, all-equal, already-sorted, reverse-sorted, unicode combining marks, `""` vs `nil`, DST transition dates, leap day, currency zero-decimal (JPY).

### Structurally valid domain objects

For anything with referential integrity, generate the *graph*, not the fields. Generate parent first, derive child keys from it.

```typescript
const invoice = () => fc.record({ id: fc.uuid(), currency: fc.constantFrom("USD","EUR","JPY") })
  .chain(inv => fc.record({
    invoice: fc.constant(inv),
    lines: fc.array(fc.record({
      invoiceId: fc.constant(inv.id),                       // FK derived, not filtered
      amount: money(inv.currency),                          // precision follows currency
    }), { minLength: 1, maxLength: 10 }),
  }));
```
`chain`/`bind`/`flat_map` (fast-check `chain`, Hypothesis `flatmap`/`st.builds` with `@composite`, StreamData `bind`) is how dependent structure is expressed. If your generator does not use it, your generated objects are probably not internally consistent.

### Size and complexity parameters

Every framework threads a size parameter. Two rules:

1. **Bound recursion explicitly.** Unbounded recursive generators blow the stack or produce megabyte values. Use `fc.letrec` + `fc.memo` with depth, Hypothesis `st.recursive(base, extend, max_leaves=...)`, StreamData `tree/2` with `scale`.
2. **Do not run all properties at the same size.** Small sizes (lists ≤ 5) find logic bugs faster and shrink better; occasional large sizes find performance and overflow bugs. Split into two properties rather than compromising on one size.

> Generators and factories overlap heavily. For sharing construction logic between PBT generators and example-test factories, see [fixture-framework-design.md](fixture-framework-design.md).

## Shrinking

Shrinking is the feature that makes PBT usable. Without it a failure is "list of 47 random records, one of which matters." With it, the report is `[0, 0]`.

| Model | How it works | Frameworks | Consequence |
|---|---|---|---|
| **Type-based / external** | Shrinker looks at the *value* and applies type-generic reductions | classic QuickCheck, PropEr | Fast, but can shrink out of the valid domain |
| **Integrated** | Shrinker replays the generator against a smaller random source, so every shrunk value is one the generator could have produced | Hypothesis, fast-check, StreamData (Hedgehog-style) | Shrunk values are valid by construction |

**The canonical failure:** a type-based shrinker on a constrained generator. You generate `Order` with a valid coupon and non-empty lines; the shrinker minimizes `lines` to `[]` and blanks the coupon; the property now fails for a reason the SUT was never meant to handle, and you spend an hour on a bug that does not exist. Symptoms: the minimal counterexample violates a documented precondition.

Fixes, in order of preference:

1. Use a framework with integrated shrinking (all three recommended below have it — this is a strong reason to prefer them over classic QuickCheck ports).
2. Assert the precondition inside the property so an invalid shrink fails the *precondition assertion* loudly rather than the behavior assertion. `assert length(order.lines) > 0, "generator invariant violated by shrinker"`.
3. Generate a seed value and construct inside the property body — the shrinker then shrinks the seed, and construction re-establishes validity.

```elixir
# Shrink-safe: shrink the seed ints, rebuild the valid object inside the property.
property "applying a discount never yields a negative total" do
  check all n <- integer(1..10), cents <- list_of(integer(0..100_000), length: n),
            pct <- integer(0..100) do
    order = Order.new(Enum.map(cents, &Line.new/1))   # always valid, whatever n/cents shrink to
    assert Order.total(Order.discount(order, pct)) >= 0
  end
end
```

Do not write custom shrinkers unless you have measured that the default is producing unreadable counterexamples. When you must (PropEr `?SHRINK`, `?LETSHRINK`), shrink toward a value that is still domain-valid and still *reproduces the failure* — a shrinker that changes the failure mode is worse than none.

## Stateful / Sequential Property Testing

Most real defects live in *sequences*, not single calls. Stateful PBT generates a command sequence, runs it against the SUT and against a simplified model, and checks a postcondition after each step.

```
generate [cmd1, cmd2, ...]  →  for each cmd:
     precondition(model, cmd)?  → skip/regenerate if false
     result := run(sut, cmd)
     model' := next(model, cmd)
     postcondition(model, cmd, result)?
shrink = remove commands, then shrink each command's args
```

The model is deliberately dumber than the SUT: a dict for a cache, a list for a queue, a counter for a rate limiter. Shrinking on command sequences is what makes this pay — a 40-command failure reduces to the 3 commands that matter.

This *is* model-based testing in its practical form, and it is where most teams should start rather than with a formal model tool.

> For model construction, coverage criteria over the model, the abstraction gap, and full runnable stateful examples in all three stacks, see [model-based-testing.md](model-based-testing.md).

## Reproducibility and Flake Risk

PBT is nondeterministic by construction. Treated carelessly it becomes the largest single contributor to a suite's flake rate — a test that fails on one CI run in thirty, on an input nobody can reproduce.

Four rules, non-negotiable:

| Rule | Why | How |
|---|---|---|
| **Print and record the seed on every run** | A failure you cannot replay is not a bug report | Elixir: ExUnit prints `--seed`; pass it to `check all` config. fast-check prints `seed` and `path` in the failure. Hypothesis prints a `@reproduce_failure` blob and stores the case in `.hypothesis/examples` |
| **Pin every counterexample as an example test, immediately** | The generator may never produce that input again; the regression must be permanent | Hypothesis `@example(...)`; fast-check `fc.assert(prop, { examples: [[...]] })`; Elixir: write a plain `test` beside the property |
| **Fixed run count in CI, higher count nightly** | CI must be time-bounded and its variance small; exploration belongs off the critical path | CI: 100–200 runs. Nightly: 10k+, with the corpus/example DB persisted between runs |
| **Never let a PBT failure be auto-retried** | Retrying re-rolls the dice and hides a real defect as a flake | Exclude property tests from any rerun-on-failure policy |

Additional practice: check the Hypothesis example database (`.hypothesis/`) into CI cache — not into git — so previously-failing inputs are replayed first on subsequent runs. fast-check's equivalent is manual: pin them as `examples`.

A property test that is *slow* is also a flake risk, because it will be the one that times out. Budget: a property should be under ~2s at CI run counts. If it is not, shrink the generator size, not the run count.

> For classification and quarantine of the failures that remain, see [flaky-tests-and-determinism.md](flaky-tests-and-determinism.md).

## When PBT Is the Wrong Tool

| Situation | Why PBT fails | Do instead |
|---|---|---|
| Thin CRUD with no laws | The only "property" is "the row we wrote is the row we read," which tests the ORM, not you | Two example tests and a contract test |
| The property is harder to find than enumerating cases | You will spend a day and produce a tautology | Equivalence partitioning + boundary values ([combinatorial-testing-oats.md](combinatorial-testing-oats.md)) |
| Behavior is a table of business rules | The "law" *is* the table; a property restates it | Parameterized example tests, one row per rule |
| Output depends on external state you cannot model | Generation produces noise; failures are environmental | Contract tests + fakes ([contract-and-integration-testing.md](contract-and-integration-testing.md)) |
| Untrusted binary input, crash-hunting | You want coverage-guided mutation over bytes, not typed generation | [fuzz-testing.md](fuzz-testing.md) |
| Single float comparison with tolerance | Generators will find `NaN`/denormals and you will fight the generator, not the bug | Bounded generator or an example test |

Cost note: a property test typically costs 2–4× an example test to write and is *harder* to read at 2am. It earns that back only where the input domain is genuinely large. Applying PBT uniformly across a suite is a well-known way to make a suite slower and less legible with no adequacy gain.

## Per-Stack Reference

### Elixir — StreamData / PropEr

StreamData ships with Elixir (`{:stream_data, "~> 1.0", only: [:dev, :test]}`) and has integrated shrinking. PropEr is the choice for stateful (`proper_statem`, `proper_fsm`).

```elixir
defmodule Money.PropertyTest do
  use ExUnit.Case, async: true
  use ExUnitProperties

  defp currency, do: member_of(~w(USD EUR JPY))
  defp money do
    gen all c <- currency(),
            units <- integer(-1_000_000..1_000_000) do
      Money.new(units, c)                      # constructed, never filtered
    end
  end

  property "encode/decode round-trips" do
    check all m <- money(), max_runs: 200 do
      assert {:ok, ^m} = Money.decode(Money.encode(m))
    end
  end

  property "addition is commutative within a currency" do
    check all c <- currency(), a <- integer(), b <- integer() do
      x = Money.new(a, c); y = Money.new(b, c)
      assert Money.add(x, y) == Money.add(y, x)
    end
  end
end
```

Notes: `gen all` builds generators; `check all` runs properties. `max_runs` is per-property; the global default is 100 and is settable via `ExUnitProperties` options or `:stream_data` config. Filtering uses `<- gen when cond`, subject to the same exhaustion caveat. Seed comes from ExUnit's `--seed`.

> For ExUnit configuration, async safety, and Ecto sandbox interaction under property runs, see [stacks/elixir-exunit.md](stacks/elixir-exunit.md).

### JS / TS — fast-check

Integrated shrinking, works under Jest and Vitest, and includes a model-based runner (`fc.modelRun` with `fc.commands`).

```typescript
import fc from "fast-check";

const sku = () => fc.stringMatching(/^[A-Z]{3}-\d{4}$/);
const cartItem = () => fc.record({ sku: sku(), qty: fc.integer({ min: 1, max: 99 }) });

test("cart total is order-independent and non-negative", () => {
  fc.assert(
    fc.property(fc.array(cartItem(), { maxLength: 20 }), (items) => {
      const shuffled = [...items].reverse();
      expect(total(shuffled)).toBe(total(items));
      expect(total(items)).toBeGreaterThanOrEqual(0);
    }),
    { numRuns: 200, seed: Number(process.env.FC_SEED) || undefined },
  );
});
```
On failure fast-check prints the counterexample, the `seed`, and a `path` — replay with `{ seed, path }`. Pin regressions via the `examples` option. `fc.pre(...)` is the in-property precondition and carries the same rejection-rate warning as `filter`.

> For Jest/Vitest wiring and the module-mocking hazards that bite property runs, see [stacks/js-ts.md](stacks/js-ts.md).

### Python — Hypothesis

The most mature ecosystem: integrated shrinking, an on-disk example database that replays past failures, `@example` for pinning, and `RuleBasedStateMachine` for stateful work.

```python
from hypothesis import given, strategies as st, settings, example, HealthCheck

@st.composite
def orders(draw):
    currency = draw(st.sampled_from(["USD", "EUR", "JPY"]))
    exp = 0 if currency == "JPY" else 2
    lines = draw(st.lists(st.integers(min_value=0, max_value=10**6), min_size=1, max_size=8))
    return Order(currency=currency, exponent=exp, lines=lines)

@settings(max_examples=200, deadline=None, suppress_health_check=[HealthCheck.too_slow])
@example(Order(currency="JPY", exponent=0, lines=[1]))       # pinned regression, 2026-04-11
@given(orders(), st.integers(min_value=0, max_value=100))
def test_discount_never_negative_and_is_monotone(order, pct):
    assert total(discount(order, pct)) >= 0
    assert total(discount(order, pct)) <= total(order)
```
`assume(...)` is the rejection primitive — use sparingly. `deadline` defaults to 200ms per example and will flag slow properties as errors; set it deliberately rather than disabling it reflexively. `--hypothesis-seed` pins a run; `@reproduce_failure` blobs replay a specific failure.

> For pytest fixture scoping under `@given` (function-scoped fixtures do **not** re-run per example — a classic contamination bug), see [stacks/python-pytest.md](stacks/python-pytest.md).

### C / C++ — thinner ground

Be honest about this ecosystem. Options, roughly in order of practicality:

| Option | Status | Notes |
|---|---|---|
| **theft** (C) | Small, maintained property/shrink library | Hand-written generators and shrinkers; integrated-shrink is not the model |
| **RapidCheck** (C++) | QuickCheck port with shrinking, GoogleTest integration | The default choice for C++ |
| **Hand-rolled generators over a PRNG** | Always available | Seed from `argv`, log it, print the failing seed; write the shrinker only if failures are unreadable |
| **libFuzzer as a property harness** | Very effective | Structure the fuzz target so the "property" is an `assert`; you get coverage-guided input search and a corpus for free |

The last row is the underrated one: for C/C++, a libFuzzer target with `assert`ed invariants gives most of PBT's value with better input search, at the cost of no typed generators.

> For libFuzzer targets, sanitizers, and corpus management, see [fuzz-testing.md](fuzz-testing.md) and [stacks/c-cpp-unity.md](stacks/c-cpp-unity.md).

## Worked Example: Property-Testing a Paginated Query API

Pagination is a near-perfect PBT target: a large input space (page size × offset × filter × concurrent writes), no obvious single expected value, and a set of laws everyone assumes and nobody tests.

**The SUT:** `list_orders(filter, limit, cursor) -> {rows, next_cursor}`.

**The properties:**

| Property | Law | Bug it catches |
|---|---|---|
| Page size respected | `len(rows) <= limit` | Off-by-one in `LIMIT n+1` peek logic |
| No duplicates across pages | Walking all pages yields distinct ids | Offset pagination over a non-unique sort key |
| Union equals full set | `⋃ pages == list_all(filter)` | Rows skipped at page boundaries when the sort key ties |
| Stable ordering | Concatenated pages are sorted by the requested key | Missing tiebreaker in `ORDER BY` |
| Termination | Walk terminates in `⌈n/limit⌉` requests | Cursor that fails to advance on a tie — an infinite loop in production |
| Filter respected | Every row satisfies `filter` | Filter applied after pagination |

```python
@settings(max_examples=200, deadline=None)
@given(
    orders=st.lists(order_row(), min_size=0, max_size=60, unique_by=lambda o: o.id),
    limit=st.integers(min_value=1, max_value=25),
    filt=st.sampled_from([None, "open", "closed"]),
)
def test_pagination_laws(db, orders, limit, filt):
    seed_orders(db, orders)                      # fresh fixture per example
    expected = sorted([o for o in orders if filt is None or o.status == filt],
                      key=lambda o: (o.created_at, o.id))

    pages, cursor, guard = [], None, 0
    while True:
        guard += 1
        assert guard <= len(orders) // limit + 2, "cursor failed to advance"   # termination
        rows, cursor = list_orders(db, filter=filt, limit=limit, cursor=cursor)
        assert len(rows) <= limit                                             # page size
        pages.append(rows)
        if cursor is None:
            break

    flat = [r for p in pages for r in p]
    assert len({r.id for r in flat}) == len(flat)                             # no duplicates
    assert [r.id for r in flat] == [o.id for o in expected]                   # union + order
    assert all(filt is None or r.status == filt for r in flat)                # filter
```

Two design notes that make this test work rather than flake:

- **The `guard` counter turns a hang into a failure.** Without it, the tie-breaker bug produces an infinite loop and a CI timeout with no diagnosis. Always bound a generated loop.
- **`unique_by=lambda o: o.id`** in the generator prevents a generator bug (duplicate primary keys) from masquerading as a SUT bug. Generator invariants that the SUT relies on should be enforced in the generator, and asserted at the top of the property if the shrinker might break them.

The ties case is the one this finds and hand-written tests do not: generate 40 orders whose `created_at` collides, page at `limit=3`, and any implementation using `ORDER BY created_at` with offset or a single-column cursor will drop or repeat rows. Shrinking reduces it to two rows with equal timestamps and `limit=1` — a two-line regression test to pin.

> For running this against a real database without cross-example contamination, see [fixture-management.md](fixture-management.md).
> For the contract-test layer that verifies the cursor format between services, see [contract-and-integration-testing.md](contract-and-integration-testing.md).

## Adoption Checklist

1. Pick one module with a large input domain and an existing bug history.
2. Write the round-trip or invariant property first; it is usually one of the two.
3. Run mutation testing on that module before and after. If the mutation score does not move, the property is tautological — go back to the catalog.
4. Construct generators; ban `filter` above a 20% rejection rate in review.
5. Pin every counterexample as an example test in the same commit as the fix.
6. Set `max_examples`/`numRuns`/`max_runs` explicitly per property; do not rely on the default.
7. Add a nightly job at 50–100× the CI run count with the example database persisted.
8. Exclude property tests from any rerun-on-failure policy.
