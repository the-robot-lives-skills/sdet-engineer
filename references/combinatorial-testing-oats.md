# Combinatorial Testing And OATS

This file covers how to shrink a large parameter space into a small test set that still finds
the defects an exhaustive run would find: equivalence partitioning, boundary value analysis,
orthogonal arrays, pairwise/n-wise generation, constraint handling, and how to prove the
reduction didn't cost you anything. Read it when a feature has more independent inputs than you
can afford to cross-product, or when a "matrix" of flags/config/parameters is untested outside
the happy path.

## The Combinatorial Explosion Problem

Exhaustive testing means one test per element of the Cartesian product of every parameter's
value set. It grows multiplicatively, not additively.

| Parameters | Values each | Exhaustive combinations |
|---|---|---|
| 3 | 3 | 27 |
| 5 | 3 | 243 |
| 10 | 3 | 59,049 |
| 10 | 4 | 1,048,576 |
| 20 | 3 | ~3.5 × 10^9 |

Ten parameters at three values each is 59,049 combinations. At one test per second of CI time
that is 16.4 hours for one feature, and it does not include boundary or negative cases. No team
runs this. The real question is never "should we test everything" — it's already been decided
by the size of the space — the question is what fraction of that space to sample and how to pick
the sample so it isn't wasted.

**Random sampling is worse than structured sampling at equal budget.** Pick 200 combinations at
random from that 59,049 and you get uneven coverage: some parameter-value pairs appear in dozens
of the 200, others appear zero times, and some pairs of values never co-occur at all — so a
defect that only triggers when `region=eu` combines with `currency=JPY` can go completely
unsampled while you burn budget re-testing `region=us`/`currency=USD` combinations you already
know pass. A structured design (orthogonal array or greedy pairwise) spends the same 200 tests
but guarantees every pair of values from every pair of parameters appears at least once. Same
budget, provably better coverage of the interaction space that actually causes defects (see
NIST evidence below). Never justify a hand-picked or random subset as "good enough" without at
least checking it against a pairwise baseline — the generator is free and takes seconds to run.

> For the general technique-selection question (when combinatorial vs. property vs. model-based
> testing applies), see [test-strategy-and-architecture.md](test-strategy-and-architecture.md).

## Equivalence Partitioning

Partition each parameter's domain into classes where every member of a class is expected to
provoke the *same code path and same outcome*. Test one representative per class instead of
every value.

**The partition must be justified by behavior, not by syntax.** For a function
`applyDiscount(pct: number)`:

- Wrong partitioning (by type): "it's a number, so test 0, 1, -1, 3.14." This tells you nothing
  about the function's actual branches.
- Right partitioning (by behavior boundary in the code): read the implementation. If it branches
  on `pct <= 0`, `0 < pct < 1`, `pct >= 1`, the classes are: non-positive (rejected), fractional
  positive (applied as a percentage), integer-or-greater (probably a bug — is 1 meant as 100%?).
  Representatives: `-5`, `0.15`, `1`.

**The common mistake**: partitioning on the input's declared type (string vs. int, nullable vs.
required) instead of on where the *implementation* changes behavior. Type-based partitions are a
reasonable starting point for finding candidate boundaries, but they are not partitions until
you've confirmed each one maps to a distinct code path. Two classes that hit the same `if` branch
are one class, not two — testing both wastes a test slot that could have covered a real boundary
elsewhere. Conversely, a single declared type can hide multiple behavior partitions (e.g. a
`string email` parameter has distinct classes for "valid format," "valid format but domain has no
MX record," "exceeds max length," "contains characters requiring normalization").

**Justify the representative in the test name or comment** — "why this value, not just what
value" — so the next engineer knows whether a value change still exercises the intended class:

```python
def test_discount_rejects_non_positive_percentage():
    # representative of the "pct <= 0" class; -5 chosen arbitrarily, any negative works
    with pytest.raises(ValueError):
        apply_discount(price=100, pct=-5)
```

## Boundary Value Analysis

Off-by-one errors are the most common defect class BVA targets — `<` vs `<=`, `for i in
range(n)` vs `range(n+1)`, inclusive vs exclusive ranges — because boundaries are exactly where a
programmer's mental model of a condition and the code's actual condition are most likely to
diverge.

**2-value BVA**: test the boundary and one value just past it (`min`, `min-1`) — cheaper, catches
most off-by-ones, misses boundaries where the interesting behavior is centered exactly on the
edge.

**3-value BVA** (Beizer): test six points per boundary — `min-1, min, min+1, max-1, max, max+1`.
More expensive but catches defects where the correct behavior at the boundary itself (not just
adjacent to it) is what's wrong, e.g. a fencepost error where the boundary value is silently
dropped from an otherwise-correct inequality.

```javascript
// boundary: page size limit of 100 items
test.each([99, 100, 101])('pagination at page-size boundary (%i items)', (n) => {
  const page = paginate(makeItems(n), { pageSize: 100 });
  expect(page.items.length).toBe(Math.min(n, 100));
});
```

**Boundaries exist outside numeric ranges** — the same off-by-one logic applies to any ordered or
sized domain:

| Domain | Boundaries to test |
|---|---|
| String length | empty string, length 1, max length, max length + 1 |
| Collection | empty, single element, page-size limit, page-size limit + 1 |
| Date/time | epoch (1970-01-01), DST transition instants, leap day (Feb 29), leap second, year boundary |
| Numeric range | min-1, min, min+1, max-1, max, max+1, zero (if in range), signed overflow point |
| Pagination/cursor | first page, last page, exactly-one-page result set |
| File size | 0 bytes, 1 byte, block-size boundary, max upload size |

A defect at `pageSize=100` items is far more likely than a defect at `pageSize=57` — pick
boundary points from the code's actual constants (`MAX_PAGE_SIZE`, `MAX_UPLOAD_BYTES`), not from
round numbers you assume the implementation uses.

## Orthogonal Arrays

An **orthogonal array** `L_n(s^k)` is a matrix with `n` rows (test cases), `k` columns
(parameters), each cell filled from `s` levels (values), with the **balance property**: for
every pair of columns, every possible pair of level-values appears the same number of times
across the rows. That balance property is exactly what guarantees pairwise coverage — you don't
have to check it case by case, it falls out of the array's construction.

`L9(3^4)` — 9 rows, up to 4 parameters, 3 levels each (covers what would otherwise be 3^4 = 81
combinations):

| Row | P1 | P2 | P3 | P4 |
|---|---|---|---|---|
| 1 | 0 | 0 | 0 | 0 |
| 2 | 0 | 1 | 1 | 1 |
| 3 | 0 | 2 | 2 | 2 |
| 4 | 1 | 0 | 1 | 2 |
| 5 | 1 | 1 | 2 | 0 |
| 6 | 1 | 2 | 0 | 1 |
| 7 | 2 | 0 | 2 | 1 |
| 8 | 2 | 1 | 0 | 2 |
| 9 | 2 | 2 | 1 | 0 |

Mapping 4 three-valued parameters (`role ∈ {admin, editor, viewer}`, `plan ∈ {free, pro,
enterprise}`, `region ∈ {us, eu, apac}`, `device ∈ {desktop, mobile, tablet}`) onto the columns
in order gives 9 test cases where every (role, plan), (role, region), (role, device), (plan,
region), (plan, device), and (region, device) pair appears at least once — versus 81 for
exhaustive.

**Two mapping problems you will hit immediately:**

1. **Fewer parameters than columns ("unused column")** — if you only have 3 parameters, drop the
   last column entirely. Do not fill it with a dummy parameter; an unused column with fabricated
   values wastes no test cases (the array still has 9 rows) but do double check your generator
   isn't silently treating a leftover column as a real parameter it now expects you to assert on.
2. **Fewer values than levels ("value folding")** — if a parameter only has 2 real values (say
   `device ∈ {desktop, mobile}`) but the array has 3 levels, either fold two of the array's levels
   onto the same value (e.g. levels 0 and 2 both map to `desktop`, level 1 maps to `mobile`) —
   this is standard practice and keeps balance approximately intact — or pick a different base
   array that matches your level count (a mixed-level array, or run separate L4(2^3) / L9(3^4)
   arrays for the 2-valued and 3-valued parameter groups and combine). Don't invent a third fake
   value just to fit the table; that produces a test case that doesn't correspond to anything a
   user can actually configure.

In practice you will not hand-build arrays past `L9`/`L18` — you generate them (see Tooling
below). Knowing the construction matters for auditing generator output and for explaining to a
reviewer why 9 rows can stand in for 81.

## Pairwise / All-Pairs vs. N-Wise

**Pairwise (2-way)** requires every pair of parameter values to co-occur in at least one test.
**N-wise** extends the guarantee to every combination of N parameters' values.

**NIST SP 800-142 empirical finding** (Kuhn, Wallace, Kuhn/Reilly/Kacker's cross-domain studies of
production software failures across medical devices, network security, and server software):
most fault-triggering combinations involve very few parameters interacting.

| Interaction strength | Cumulative % of faults triggered (typical range across NIST studies) |
|---|---|
| 1-way (single parameter value) | 20–40% |
| 2-way (pairwise) | 55–75% |
| 3-way | 90%+ |
| 4–6-way | approaches 100% |
| Beyond 6-way | essentially no additional faults observed |

No study observed a fault requiring more than 6 simultaneously interacting parameters. This is
the empirical justification for treating pairwise as the default floor, not an arbitrary
convention.

**Reduction numbers for a realistic example** — 6 parameters, 4 values each (4^6 = 4,096
exhaustive):

| Strategy | Test count | Coverage guarantee |
|---|---|---|
| Exhaustive | 4,096 | 100% of combinations |
| 3-wise | ~64 | every 3-parameter value combination |
| Pairwise (2-wise) | ~16–20 | every 2-parameter value combination |
| One-value-per-parameter (1-wise) | 4 | no interaction coverage |

Pairwise gets you from 4,096 to ~20 tests — a >200x reduction — while covering interactions
responsible for roughly 55–75% of real-world faults per the NIST data, and 3-wise gets you to
~64 tests covering 90%+. This is why "pairwise, plus hand-picked high-risk triples" (below) beats
either pure pairwise or blanket 3-wise for most feature-level testing budgets.

## IPOG And Greedy Generation

You will not hand-generate pairwise sets past a handful of parameters; you use a generator. Two
dominant algorithm families:

- **IPOG (In-Parameter-Order-General)**: builds the array incrementally — starts with a
  pairwise-covering array for the first 2 parameters, then extends it one parameter at a time,
  for each new parameter greedily choosing the value for each existing row that covers the most
  currently-uncovered pairs, and adding new rows only when needed to cover pairs the extension
  couldn't fit in. This is what ACTS (NIST's reference tool) implements.
- **Greedy/AllPairs-style algorithms**: similar idea without IPOG's formal parameter-ordering
  guarantee — repeatedly pick the next test case that covers the most still-uncovered pairs,
  until none remain.

**Why generated sets differ run to run**: both families make locally greedy choices, and ties
(multiple candidate rows covering the same number of uncovered pairs) are broken arbitrarily —
by hash order, insertion order, or an internal RNG seed. Two runs of the same tool on the same
input can produce covering arrays of different size and different concrete rows, both valid
(both achieve pairwise coverage), neither canonical.

**Why that matters for reproducibility**: if you regenerate the pairwise set on every CI run, (a)
a flaky or newly-failing test today may vanish tomorrow because the generator produced a
different row that no longer happens to include the failing combination, and (b) you cannot
diff "what changed" between two test runs of the same feature, because the *test cases
themselves* changed, not just the code under test.

**Rule: generate once, pin the output into the repository, regenerate deliberately.** Treat the
generated matrix as a checked-in fixture (e.g. `test/fixtures/checkout_pairwise.csv` or a
generated-but-committed source file), not as a build step. Regenerate only when parameters or
values change, and review the diff like any other test change.

## Constraints

Real parameter spaces have invalid combinations that the domain forbids — `payment_method =
invoice` requires `account_type = business`; `region = eu` combined with `data_residency =
us_only` is nonsensical. Feeding these into a generator unconstrained produces test cases that
fail for a reason that has nothing to do with the code under test — you get a "failure" that is
actually invalid input, and it either has to be manually filtered out of the generated set or, if
not, it trains the team to write a "reject invalid combination" special-case just to make an
uninteresting generated row pass.

**Express constraints as forbidden-value combinations or logical implications**, not by pruning
rows by hand:

```
# ACTS-style constraint syntax (conceptually — check your tool's actual grammar)
IF [payment_method] = "invoice" THEN [account_type] = "business";
IF [region] = "eu" THEN [data_residency] != "us_only";
```

Most generators (ACTS, PICT) accept a constraint file alongside the parameter/value file and
exclude forbidden combinations from the covering array while still satisfying pairwise coverage
over the *valid* subspace. If your tool doesn't support constraints natively, generate
unconstrained, then filter rows against the constraint predicates before committing the pinned
set — but prefer native constraint support, since post-filtering can leave pairwise gaps that the
generator would otherwise have filled with a different valid row.

**Constraints should also become their own explicit negative tests** — "invoice payment method
without business account is rejected" is a real test case, just not a row in the combinatorial
matrix; put it in `xunit-test-patterns.md`-style example-based tests, not the pairwise set.

## When Pairwise Is Insufficient

Pairwise is a floor, not a ceiling. Add hand-picked cases on top when:

- **Known 3-way (or higher) interactions** — if a bug report, incident, or domain knowledge says
  three specific parameters interact (e.g. `currency=JPY` + `rounding_mode=bankers` +
  `locale=ja_JP` has historically broken formatting), that exact tuple must be a test case
  regardless of whether the pairwise generator happened to include it.
- **Safety-critical or compliance paths** — combinations gating money movement, authz decisions,
  or regulated behavior (HIPAA, PCI) get exhaustive or near-exhaustive coverage over their local
  parameter subset even if the parent feature is otherwise pairwise-tested. DO-178C's MC/DC
  requirement for airborne software is the extreme end of this principle: some domains mandate
  coverage strength beyond what fault-density statistics alone would justify, because the cost of
  a missed defect is not linear.
- **Cheap and high-value exhaustive subsets** — if a sub-space is small (3 parameters × 2 values
  = 8 combinations) and cheap to run, just run all 8 instead of computing a pairwise reduction
  that would only save you 2–3 tests. Reduction techniques exist to manage cost; when the cost is
  already low, skip the technique.

**The rule**: pairwise (or n-wise, per the NIST table) as the automatic floor for any parameter
space you haven't specifically analyzed, plus a hand-maintained list of high-risk tuples pulled
from incident history, domain expertise, or compliance requirements, tested unconditionally.

## Verifying The Reduction

The honest validation step, which most teams skip: **prove the reduced set is as good as
exhaustive by running mutation testing against both, on a sample module, and comparing scores.**

1. Pick a module small enough to run exhaustively in CI time (or accept a slow one-time run).
2. Generate the pairwise set and the exhaustive set for its parameters.
3. Run a mutation testing tool (see `defect-seeding-and-mutation-testing.md`) against the code
   under test twice: once with only the pairwise-derived test cases active, once with the
   exhaustive set.
4. Compare mutation scores. If pairwise's score is within a small margin of exhaustive's (teams
   commonly accept anything at or above ~95% of the exhaustive score), the reduction is validated
   for that module and you have evidence, not assumption, for using pairwise elsewhere in the
   same codebase.
5. If pairwise's score is meaningfully lower, the module likely has real n-way interactions
   (n > 2) — treat that as a signal to add 3-wise coverage or the hand-picked tuples from the
   section above, not as a reason to distrust combinatorial testing generally.

This is expensive to do for every feature, which is exactly why it's rarely done — but doing it
once per codebase, on a representative module, gives you a defensible answer the next time
someone asks "how do you know pairwise is enough here."

> For the mutation testing mechanics this validation step depends on, see
> [defect-seeding-and-mutation-testing.md](defect-seeding-and-mutation-testing.md).

## Tooling

| Tool | Source | Notes |
|---|---|---|
| PICT | Microsoft (open-sourced) | Command-line, text-based parameter/value model + constraint syntax, widely used, fast |
| ACTS | NIST | Reference implementation of IPOG and related algorithms; GUI and CLI; supports constraints and mixed-strength (n-wise) coverage |
| AllPairs | Community (multiple language ports) | Simpler greedy algorithm, good for smaller parameter sets, less constraint support |
| Library-level (per stack) | See table below | For teams that want generation inline with test code rather than a separate CLI step |

**Feeding a generated set into parameterized tests:**

Elixir (ExUnit, module attribute loop):

```elixir
@pairwise_cases [
  %{role: :admin, plan: :free, region: :us, device: :desktop},
  %{role: :editor, plan: :pro, region: :eu, device: :mobile},
  # ... rest of pinned pairwise set, generated once, committed here
]

for {case, idx} <- Enum.with_index(@pairwise_cases) do
  @tag case: case
  test "checkout pairwise case #{idx}: #{inspect(case)}", %{case: case} do
    result = Checkout.run(case)
    assert result.status in [:ok, :rejected]
  end
end
```

JS/TS (`test.each`):

```typescript
import pairwiseCases from './fixtures/checkout-pairwise.json';

test.each(pairwiseCases)('checkout pairwise %j', (params) => {
  const result = runCheckout(params);
  expect(result.status).toMatch(/ok|rejected/);
});
```

Python (`pytest.mark.parametrize`):

```python
import json
import pytest

with open("fixtures/checkout_pairwise.json") as f:
    PAIRWISE_CASES = json.load(f)

@pytest.mark.parametrize("params", PAIRWISE_CASES, ids=lambda p: str(p))
def test_checkout_pairwise(params):
    result = run_checkout(**params)
    assert result.status in ("ok", "rejected")
```

C (table-driven Unity):

```c
typedef struct { const char *plan; const char *region; const char *device; int expect_ok; } case_t;

static const case_t pairwise_cases[] = {
    {"free", "us", "desktop", 1},
    {"pro",  "eu", "mobile",  1},
    /* ... rest of pinned pairwise set */
};

void test_checkout_pairwise(void) {
    for (size_t i = 0; i < sizeof(pairwise_cases)/sizeof(case_t); i++) {
        checkout_result_t r = run_checkout(pairwise_cases[i].plan,
                                            pairwise_cases[i].region,
                                            pairwise_cases[i].device);
        TEST_ASSERT_EQUAL(pairwise_cases[i].expect_ok, r.ok);
    }
}
```

> For stack-specific parameterization idioms beyond this snippet, see
> [stacks/elixir-exunit.md](stacks/elixir-exunit.md), [stacks/js-ts.md](stacks/js-ts.md),
> [stacks/python-pytest.md](stacks/python-pytest.md), [stacks/c-cpp-unity.md](stacks/c-cpp-unity.md).

## Worked Example: Checkout Feature End To End

**Feature**: checkout with 6 parameters:

| Parameter | Values |
|---|---|
| `payment_method` | card, paypal, invoice |
| `account_type` | personal, business |
| `region` | us, eu, apac |
| `currency` | usd, eur, jpy |
| `coupon` | none, percent_off, fixed_off |
| `shipping_speed` | standard, express |

Exhaustive: 3 × 2 × 3 × 3 × 3 × 2 = 324 combinations.

**Constraint**: `payment_method = invoice` requires `account_type = business` (invoicing is a
business-only payment term).

**Equivalence partitioning applied first**: `coupon` values `percent_off` and `fixed_off` hit
different discount-calculation branches so both stay as separate classes (not collapsed); no
other parameter had internally-redundant values in this feature, so partitioning didn't reduce
the raw table further before generation.

**Generated pairwise set** (via PICT with the constraint above), pinned to
`test/fixtures/checkout_pairwise.json`, 12 rows instead of 324:

```json
[
  {"payment_method": "card",    "account_type": "personal", "region": "us",   "currency": "usd", "coupon": "none",        "shipping_speed": "standard"},
  {"payment_method": "paypal",  "account_type": "personal", "region": "eu",   "currency": "eur", "coupon": "percent_off", "shipping_speed": "express"},
  {"payment_method": "invoice", "account_type": "business", "region": "apac", "currency": "jpy", "coupon": "fixed_off",   "shipping_speed": "standard"},
  {"payment_method": "card",    "account_type": "business", "region": "eu",   "currency": "jpy", "coupon": "none",        "shipping_speed": "express"},
  {"payment_method": "paypal",  "account_type": "business", "region": "us",   "currency": "eur", "coupon": "fixed_off",   "shipping_speed": "standard"},
  {"payment_method": "invoice", "account_type": "business", "region": "us",   "currency": "usd", "coupon": "percent_off","shipping_speed": "express"},
  {"payment_method": "card",    "account_type": "personal", "region": "apac", "currency": "eur", "coupon": "fixed_off",  "shipping_speed": "express"},
  {"payment_method": "paypal",  "account_type": "personal", "region": "apac", "currency": "usd", "coupon": "none",       "shipping_speed": "standard"}
]
```

(Truncated for readability; a real PICT run over this model produces ~10–14 rows depending on
tie-breaking — pin whatever your generator actually emits, do not hand-edit toward a round
number.)

**Hand-added high-risk tuple** (not guaranteed by pairwise, added because of a past incident):
`currency=jpy` + `coupon=percent_off` + `shipping_speed=express` — JPY has no minor unit, and a
percent-off discount rounding routine previously produced fractional yen. Added as its own test,
outside the generated set.

**Resulting parameterized test file** (JS/TS shown; same pattern applies per the Tooling section
above):

```typescript
import pairwiseCases from './fixtures/checkout-pairwise.json';

describe('checkout — pairwise', () => {
  test.each(pairwiseCases)('checkout %j', async (params) => {
    const result = await runCheckout(params);
    expect(result.status).toBe('ok');
  });
});

describe('checkout — invalid combinations rejected', () => {
  test('invoice payment method without business account is rejected', async () => {
    const result = await runCheckout({ payment_method: 'invoice', account_type: 'personal' });
    expect(result.status).toBe('rejected');
    expect(result.reason).toBe('invoice_requires_business_account');
  });
});

describe('checkout — known high-risk interaction', () => {
  test('JPY percent-off discount with express shipping does not produce fractional yen', async () => {
    const result = await runCheckout({
      payment_method: 'card', account_type: 'personal', region: 'apac',
      currency: 'jpy', coupon: 'percent_off', shipping_speed: 'express',
    });
    expect(Number.isInteger(result.total_minor_units)).toBe(true);
  });
});
```

324 combinations reduced to ~10 pairwise tests, 1 constraint-driven negative test, and 1
hand-picked high-risk tuple — 12 tests total covering every pairwise interaction plus the one
known 3-way interaction pairwise wouldn't guarantee.

> For the parameter/value worksheet used to plan this before generation, see
> `assets/oats-matrix-template.md`.
> For a domain-invariant that holds across the whole input space rather than a discrete
> parameter grid, see [property-based-testing.md](property-based-testing.md).
> For sequencing checkout as a multi-step stateful workflow instead of a single-call parameter
> grid, see [model-based-testing.md](model-based-testing.md).
> For seeding realistic defects to validate any of these test sets, see
> [defect-seeding-and-mutation-testing.md](defect-seeding-and-mutation-testing.md).
