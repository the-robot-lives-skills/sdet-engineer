# Defect Seeding And Mutation Testing

The experiments that turn "the suite passes" into evidence: inject defects into the system under
test and measure how many the suite catches. Covers mutation testing mechanics and operators, how
to triage survivors (the part that actually improves a suite), equivalent-mutant handling, cost
control in CI, classic error seeding with the capture-recapture estimator, and how to build a
defect corpus from your own git history. Read this when someone asks whether the tests are any
good, before and after any large test refactoring, and whenever a coverage number needs
calibrating.

These are rungs 5 and 6 of the Adequacy Ladder — the first rungs that answer "would this suite
have caught the bug."

## Mutation Testing Mechanics

The loop, per mutant:

```
for each mutation operator O applicable at each site S in the target code:
    1. produce mutant M = source with O applied at S
    2. select the tests that cover S            (coverage-based test selection)
    3. run them against M, with a timeout
    4. classify the outcome
```

### Classification

| Outcome | Meaning | Action |
|---------|---------|--------|
| **Killed** | At least one test failed on the mutant | None. This is the good case |
| **Survived** | The full covering test set passed on the mutant | **Triage.** The entire value of the exercise is here |
| **No coverage** | No test executes the mutated line | Not a test-quality signal beyond "uncovered." Fix with coverage first |
| **Timeout** | The mutant caused non-termination | Counted as killed by convention (a hang is a detected difference), but tune the timeout — see Cost Control |
| **Runtime error / compile error** | The mutant does not build or crashes on load | Excluded from the denominator. High rates indicate an operator misconfigured for the language |
| **Ignored** | Filtered by config (excluded file, excluded operator) | Review the filter list like any exclusion list |

### Scores

```
mutation score            = killed / (killed + survived)
mutation score indicator  = killed / total_generated          (PIT's "MSI"; includes no-coverage)
corrected mutation score  = killed / (killed + survived - equivalent)
test strength             = killed / (killed + survived)  restricted to covered mutants
```

Use **corrected mutation score** for any claim about suite quality; it is the only one whose
ceiling of 100% is achievable in principle. Report the equivalent count alongside it — a corrected
score with a hidden, unbounded equivalent-mutant deduction is not falsifiable.

Report the raw counts, always, not just the percentage: `killed 214 / survived 19 / equivalent 4 /
no-coverage 31 / timeout 2`. The percentage alone hides whether the denominator moved.

### Why it works

The two assumptions underneath mutation testing, both from the original Mothra-era literature
(DeMillo, Lipton, Sayward 1978):

- **Competent programmer hypothesis** — real programs are close to correct; real defects are small
  syntactic deviations from correct code, which is what mutation operators model.
- **Coupling effect** — a test set that detects all simple (first-order) faults also detects most
  complex faults. Empirically supported; it is why first-order mutants are enough and higher-order
  mutation is a research topic rather than standard practice.

Both are approximations. They fail for defects of *omission* — a missing null check, an unhandled
case, a whole feature that was never written. Mutation testing mutates code that exists; it cannot
mutate code you forgot to write. That is the gap seeded-defect studies partially close.

## Mutation Operator Catalog

Standard operator families, their canonical abbreviations, and — the useful column — what a
survivor tells you.

| Operator | Abbrev | Example transform | A survivor means |
|----------|--------|-------------------|------------------|
| Arithmetic operator replacement | AOR | `a + b` → `a - b`, `a * b` → `a / b` | The computed value is never asserted, or only asserted for inputs where the operators agree (0, 1, identical operands) |
| Relational operator replacement | ROR | `a > b` → `a >= b`, `<`, `==`, `!=` | No test distinguishes the branches, or no test near the boundary |
| **Conditional boundary** | CBR | `>` → `>=`, `<` → `<=` only | **Missing boundary-value test.** The highest-yield single operator; off-by-one is the most common real defect it models |
| Logical connector replacement | LCR | `a && b` → `a \|\| b` | No test where the two connectives disagree — i.e. no mixed-truth-value input |
| Negate conditionals | COI / NEGATE | `if (c)` → `if (!c)` | The branch is never distinguished at all. Usually a wholly missing test, not a missing assertion |
| Remove conditionals | RC | `if (c)` → `if (true)` | Nothing exercises the false path; sometimes a genuinely redundant guard |
| Unary operator insertion | UOI | `a` → `-a`, `!a`, `a++` | Weak arithmetic verification |
| Absolute value insertion | ABS | `a` → `abs(a)`, `-abs(a)` | No negative-input test |
| Increment / decrement | INC | `i++` → `i--`, `++i` | Loop bounds and counters unverified |
| Constant replacement | CRP | `0` → `1`, `1` → `0`, `"x"` → `""` | A literal (limit, default, key, magic number) is never observed in output |
| Return-value replacement | RVR | `return x` → `return null/0/""/true/false` | The return value is discarded by the test, or asserted only for truthiness |
| Statement deletion | SDL | remove one statement | **The strongest single operator.** A survivor is either dead code or a completely unverified side effect |
| Void method call removal | VMCR | `logger.warn(x);` → removed | The call has no observed effect. Fine for logging; a real defect for `repo.save(x)` |
| Method call replacement | MCR | `s.trim()` → `s` | The transformation is never observed in the assertion |
| Exception / error-path swap | — | `raise ArgumentError` → `raise RuntimeError`, or remove the raise | The error path is exercised but the error *identity* is not asserted |

### Language-specific operators

**Elixir / Erlang** — the operators that matter here are pattern-and-guard shaped, because that is
where BEAM control flow lives:

| Mutation | Example | Survivor means |
|----------|---------|----------------|
| Clause reordering / removal | delete a `def handle(%{status: :error} = e)` clause | The clause's case is untested, or falls through to a clause that coincidentally agrees |
| Guard relaxation | `when n > 0` → `when n >= 0`; `when is_binary(x)` → `when is_bitstring(x)` | Guard boundary untested |
| Pattern widening | `{:ok, val}` → `{_, val}`; `%{a: a, b: b}` → `%{a: a}` | The error tuple / missing key case is never fed in |
| Result-tuple swap | `{:ok, r}` → `{:error, r}` | Callers or tests match with `_` or `assert {_, r}` |
| Pipe-stage removal | remove one `\|> step()` from a pipeline | That stage's effect is never observed |

**C / C++** — memory and pointer shapes that no source-level operator set covers:

| Mutation | Example | Survivor means |
|----------|---------|----------------|
| Array index shift | `a[i]` → `a[i+1]`, `a[i-1]` | Off-by-one at the buffer edge undetected — pair with ASan, which converts many of these into crashes (= kills) |
| Pointer dereference removal | `*p = v` → `p = &v` | The write is never read back |
| `sizeof` operand swap | `sizeof(buf)` → `sizeof(buf[0])` | Length handling unverified |
| Loop bound off-by-one | `i < n` → `i <= n` | Same as CBR but with a memory-safety consequence |
| Free / release removal | remove `free(p)` | No leak check in the suite. Run mutants under ASan/LSan so this becomes killable |

**JS / TS** — Stryker's mutator set adds `OptionalChaining` (`a?.b` → `a.b`), `ObjectLiteral`
(`{a:1}` → `{}`), `ArrayDeclaration` (`[1,2]` → `[]`), `Regex` (alters the pattern), and
`ArrowFunction` (`() => x` → `() => undefined`). The `Regex` mutator is disproportionately valuable
— hand-written validation regexes are almost never tested at their boundaries.

Turning operators off is a legitimate cost lever, but it moves the score. Never compare scores
across different operator sets; pin the operator configuration in version control and treat a
change to it as a change to the metric's definition.

## Reading Survivors

This is the practical core. A survivor is not a defect and not a task; it is a question. Answer it
with the decision tree, then act.

```
SURVIVOR
  |
  ├─ Is the mutated line executed by any test?
  |     no  -> NO-COVERAGE. Not a triage item. Write a test that reaches it, then re-run.
  |
  ├─ Can any observable output (return value, raised error, persisted state,
  |   emitted message, call on a collaborator) differ between original and mutant
  |   for SOME input?
  |     no  -> EQUIVALENT MUTANT. Record in the ledger with the argument. Done.
  |
  ├─ Does a test already feed an input that distinguishes them?
  |     yes -> MISSING ASSERTION. The test reaches the difference and does not look.
  |            Fix: strengthen the assertion in the existing test. Cheapest fix; do these first.
  |
  ├─ Is the distinguishing input a legitimate case the suite never supplies?
  |     yes -> MISSING TEST CASE. Add it, usually a boundary or an error path.
  |
  └─ Is the mutated code reachable from any production caller?
        no  -> DEAD CODE. Delete it. (Deleting code raises the score honestly.)
```

### Worked triage, one example per outcome

**Missing assertion.** Mutant: `rate += 0.10` → `rate -= 0.10`, survived.

```typescript
// existing test -- reaches the line, does not verify the value
it("gives gold customers a discount", () => {
  const d = discountFor(order({ tier: "gold", subtotal: 200 }));
  expect(d).toBeGreaterThan(0);          // true for +0.10 and for -0.10 combined with the
});                                      // subtotal>=100 rule. Mutant lives.
```

Fix: assert the value, not its sign. `expect(d).toBe(30);` Kills the mutant and three others
(AOR on the same line, CRP on `0.10`).

**Missing test case.** Mutant: `order.subtotal >= 100` → `> 100`, survived. Every fixture uses
`subtotal` of 50 or 200. Fix is a boundary test at exactly 100 — which is the test that should
have existed regardless of mutation testing. CBR survivors are almost always this.

**Equivalent mutant.** Mutant: `if (rate > 0.25) rate = 0.25;` → `if (rate >= 0.25)`. When `rate`
is exactly 0.25 the assignment is a no-op, so no input distinguishes the two programs. Record and
move on; do not write a test for it.

**Dead code.** Mutant: statement deletion of `if (order.subtotal <= 0) return 0;`, survived. The
caller validates the order before this point and the type forbids negatives. Two honest options:
delete the guard, or keep it and test it directly by calling `discountFor` with a zero subtotal.
Choose delete unless the function is a public API boundary where defensive input handling is part
of the contract — in which case it needs a test, so write one.

### Survivor triage priority

Not all survivors deserve equal attention. Rank them:

1. Survivors in modules on the risk list (auth, money, data deletion).
2. **SDL and RVR survivors** — these indicate whole unverified effects, not weak edges.
3. **CBR survivors** — cheap to fix, high real-defect correlation.
4. Survivors on lines that changed in the last release (churn × survival).
5. Everything else, batched.

A team that fixes categories 1-3 and defers the rest captures most of the available value.

## Equivalent Mutants

Deciding whether an arbitrary mutant is equivalent to the original is deciding program
equivalence, which is undecidable in general (reducible to the halting problem). There is no tool
that will do this for you correctly, and any tool claiming to has heuristics with false negatives.
Budget human time for it. Published rates vary widely; in ordinary application code the practical
range is roughly 2-10% of survivors, higher in code with defensive guards, logging, and
performance short-circuits.

### Fast heuristics for spotting them

| Pattern | Why equivalent |
|---------|----------------|
| Mutation inside a **performance-only** short-circuit (`if (cache.has(k)) return cache.get(k)`) | Both paths compute the same answer |
| Boundary flip where the boundary value is a **fixed point** (`if (x > MAX) x = MAX`) | At `x == MAX` both branches yield `MAX` |
| Mutation of a value **immediately overwritten** before any read | No observable difference |
| Mutation inside a **defensive guard on an unreachable state** | No input reaches it — but this is *dead code*, not equivalent; delete rather than log |
| Operator change where the operands are **provably equal or constant** (`a * 1`, `x - 0`) | Arithmetic identity |
| Mutation of **logging, tracing, or metric emission** not observed by the suite | Genuinely unobservable — unless you consider logs part of the contract, in which case assert on them |
| Change to an unused **default parameter** or a field never read | No path reads it |

The logging case is a judgment call worth making explicitly: if an audit log entry is a compliance
requirement, log emission *is* observable behavior and its mutants are not equivalent — assert on
them. Decide once, per module, and write the decision into the ledger header.

### The equivalent-mutant ledger

Re-triaging the same equivalent mutants every run is the single largest waste in a mutation
program. Keep a checked-in ledger keyed stably enough to survive refactors, and have the CI job
subtract it from the survivor list before reporting.

```yaml
# test/mutation/equivalents.yaml
- id: pricing/discount.ts:34:ConditionalExpression
  mutant: "rate > 0.25  ->  rate >= 0.25"
  argument: "At rate == 0.25 the clamp assignment is a no-op; no input distinguishes."
  triaged_by: kbrings
  triaged_on: 2026-09-05
  recheck_if: "the clamp changes from assignment to something with a side effect"
```

Rules that keep the ledger honest:

- An entry needs an `argument` a reviewer can falsify. "Looks equivalent" is not an entry.
- `recheck_if` states the change that invalidates the reasoning. Review entries whose file changed.
- Ledger additions go through code review like any other change. An unreviewed ledger is a
  mutation-score exclusion list, i.e. the mutation-testing version of `# pragma: no cover`.
- Expire entries after N releases and re-triage a sample. Programs drift.

## Cost Control

Mutation testing costs approximately `mutants × mean_runtime_of_covering_tests`. A 500-test suite
at 40 seconds with 3,000 mutants is, naively, days. Every practical deployment is an exercise in
cutting that product.

| Lever | Mechanism | Typical effect |
|-------|-----------|----------------|
| **Coverage-based test selection** | Run only tests that execute the mutated line | 10-100×. Non-negotiable; every mature tool does this by default |
| **Mutate the diff only** | Restrict mutation to files/lines changed vs the base branch | Turns a nightly job into a per-PR job |
| **Incremental / historical results** | Reuse prior classifications for unchanged mutants | Large on long-lived branches |
| **One module at a time** | Scope to the highest-risk module this week | Makes the first run feasible at all |
| **Fail-fast per mutant** | Stop at the first failing test | ~2× on suites with many covering tests |
| **Test ordering** | Run fastest / historically-most-killing tests first | 1.5-3× combined with fail-fast |
| **Timeout tuning** | `timeout = base_ms + factor × normal_runtime` | Prevents infinite-loop mutants from dominating wall time. Too tight = false kills; measure the distribution first, then set the factor at ~1.5-2× the p99 |
| **Operator sampling** | Enable a high-yield subset (CBR, SDL, ROR, RVR, LCR) | 2-4×, at the cost of comparability |
| **Mutant sampling** | Randomly sample X% of mutants | Fine for a *trend*; useless for "which survivors do I fix" |
| **Parallelism** | Shard mutants across CI workers | Linear; the easiest lever if you have runners |

**False kills are the trap.** Timeouts too tight, or a flaky suite, both classify mutants as killed
that were not. A suite with a 2% flake rate produces a mutation score inflated by roughly its
flake rate, silently. **Stabilize flake before running mutation testing**, or you are measuring
noise.

> For the flake taxonomy and structural fixes, see [flaky-tests-and-determinism.md](flaky-tests-and-determinism.md).

### A realistic CI recipe

Three tiers, because one job cannot be both fast enough for a PR and complete enough for a report.

```yaml
# 1. PR gate -- diff-scoped, minutes, blocking
mutation-pr:
  run: npx stryker run --since=origin/develop --incremental
  # fail if the mutation score of the CHANGED files is below the module floor,
  # or if any new survivor lands in a risk-listed module.

# 2. Nightly -- one rotating module, full operator set, non-blocking
mutation-nightly:
  run: npx stryker run --mutate "src/${MODULE_OF_THE_DAY}/**/*.ts"
  # publish to the report template; open a ticket per survivor category 1-3.

# 3. Quarterly -- whole repo, sharded, the number that goes in the audit
mutation-full:
  strategy: { matrix: { shard: [1,2,3,4,5,6,7,8] } }
  run: npx stryker run --mutate "$(scripts/shard-paths.sh $SHARD)"
```

Gate rules that work:

- **Never gate on an absolute repo-wide score.** Gate on the score of the diff, and on a ratchet
  (score may not fall) per risk-listed module.
- Treat a new survivor in a risk-listed module as a blocking review comment, not a red build —
  the author may legitimately mark it equivalent, and that decision belongs in review.
- Publish the survivor list as a PR comment. The survivor list is the deliverable; the percentage
  is a summary of it.

## Classic Defect Seeding (Error Seeding)

Distinct from mutation testing, and complementary. Mutation testing injects *syntactic* mutations
mechanically and exhaustively. Defect seeding injects a small number of *realistic, human-shaped*
defects by hand, and measures the fraction the suite catches.

| | Mutation testing | Defect seeding |
|---|---|---|
| Injected by | Tool, exhaustively | Human, deliberately |
| Defect shape | Single-token syntactic | Whole-mistake shaped: swapped args, wrong branch, missing check, wrong error path |
| Volume | Thousands | 10-40 |
| Models omissions? | No | Yes |
| Cost | CPU | Human hours |
| Output | Score + survivor list | Catch rate + a defect-class breakdown |

### The seed catalog

Seed defects that resemble what humans actually ship:

| Class | Concrete seed |
|-------|---------------|
| Off-by-one | `range(n)` → `range(n-1)`; `<=` → `<` on a page boundary |
| Swapped arguments | `transfer(from, to)` → `transfer(to, from)` — invisible to type systems when both are the same type |
| Wrong branch taken | Swap the bodies of an if/else |
| Missing nil/None check | Delete a guard so a nil flows into arithmetic |
| Wrong error path | Return `{:ok, nil}` where `{:error, :not_found}` belongs |
| Silent truncation | Change a decimal scale or an integer cast |
| Wrong default | Change a default from `false` to `true` in an options map |
| Missed invalidation | Delete a cache-bust after a write |
| Wrong comparison target | Compare against the pre-update value instead of the post-update value |
| Authorization inversion | `if authorized?` → `unless authorized?` on one path |
| Missing await / unhandled promise | Drop an `await`, so the assertion runs before the effect |
| Timezone / unit confusion | Seconds where milliseconds were expected |

Protocol: seed one defect at a time on a scratch branch, run the *full* suite, record
caught/not-caught and — importantly — **which test caught it and how legible the failure message
was**. A defect caught by a test whose failure says `expected true, got false` is caught but does
not localize; log that as a partial catch.

### Capture-Recapture

The estimator that turns seeding into a defect-count estimate. Borrowed from ecology
(Lincoln-Petersen mark-recapture).

```
S = number of seeded defects
s = number of seeded defects the suite/review found
n = number of real (unseeded) defects the same process found

estimated total real defects:      N̂ = n · S / s
estimated remaining real defects:  N̂ - n = n · (S - s) / s
```

Worked: seed 20 defects, the suite catches 15 (`s/S = 75%`), and the same suite run against the
real code surfaces 6 genuine defects. `N̂ = 6 × 20 / 15 = 8`. Estimated remaining: 2.

**Required assumptions, and why yours are violated:**

| Assumption | Reality |
|------------|---------|
| Seeded defects are as hard to find as real ones (equal catchability) | **Almost always violated.** Humans seed defects they can think of, in code they just read, in shapes their tests already resemble. Seeded defects are systematically easier |
| The two detection processes are independent | Violated when the same person seeds and tests |
| The defect population is closed (no new defects introduced during the study) | Violated on an active branch — freeze the code |
| Seeding does not change detection behavior | Violated if the team knows a seeding study is running |
| All seeded defects are removed afterward | Enforce mechanically: seeds live on throwaway branches, never on a shared branch, and a final diff-vs-base confirms zero seeds remain |

Because seeded defects are easier, `s` is inflated, so `N̂` is deflated. **Treat `N̂ - n` as a lower
bound on remaining defects, never an estimate of the total.** The catch rate `s/S` is likewise a
ceiling on the suite's true detection rate. Report both as bounds, with the assumption violations
stated, or the number will be quoted as fact in a status meeting.

The honest use of capture-recapture is comparative: run the same protocol before and after a test
investment and compare the bounds. The absolute number is not trustworthy; the direction and
magnitude of the change are.

## Building A Defect Corpus From Git History

The most honest adequacy measure available, and cheap for any team with a year of history: instead
of inventing defects, **use the ones you actually shipped**.

Procedure:

```bash
# 1. Find historical fix commits.
git log --since="18 months ago" --grep='^fix' --grep='hotfix' --grep='regression' \
        --regexp-ignore-case --format='%H %s' > candidates.txt

# 2. Keep commits that touch production code and are small enough to isolate
#    (<= ~40 changed lines, no accompanying refactor).
# 3. For each candidate, note the tests added in the SAME commit -- those are the
#    tests written *because* of the bug, and they must be EXCLUDED from the study.
```

For each corpus entry, on a throwaway branch from current `HEAD`:

1. Revert the production-code hunk of the fix (not the test hunk).
2. Remove the tests that were added alongside that fix.
3. Run the full current suite.
4. Record: caught / not caught / caught-but-unlocalizable, plus which layer caught it and runtime.

The resulting **historical catch rate** is the single most defensible number you can put in front
of a skeptical stakeholder: "of the last 30 production defects, the current suite would have
caught 19 before merge, 4 only at E2E, and would have missed 7." It is not a proxy — it is the
actual question, answered against the actual defect distribution of this system.

Additional value, beyond the headline number:

- **The misses cluster.** Group them by cause (missing null handling, concurrency, timezone,
  external-API contract drift, authorization). The largest cluster names your next test
  investment far more precisely than any coverage report.
- **The layer breakdown** tells you whether your pyramid shape is right for *your* defects — if
  most historical defects are only catchable at the integration layer, a unit-heavy pyramid is
  the wrong allocation.
- **The corpus is reusable.** Re-run it after a test-suite investment to measure the delta.
  This is the closest thing to a regression test for your test suite.

Caveats worth stating in the writeup: the corpus is biased toward defects that were *found*
(escapes that were never noticed are absent); reverting a fix on a modern codebase can be
infeasible where the surrounding code has since changed; and defects fixed together with a
refactor are not cleanly revertible. Expect to use 40-60% of your candidate commits.

> For turning the misses into a layered test plan, see [test-strategy-and-architecture.md](test-strategy-and-architecture.md).

## Interpreting Scores

| Corrected mutation score | Reading |
|-------------------------:|---------|
| <30% | The suite executes code without verifying it. Coverage numbers from this suite are meaningless |
| 30-60% | Typical for a suite grown without adequacy measurement. Real defects escape routinely |
| 60-75% | Healthy for ordinary application code. Survivors here are usually genuine judgment calls |
| 75-90% | Strong. Appropriate bar for core domain logic and anything on the risk list |
| 90-100% | Achievable only for small, pure, well-bounded modules — parsers, calculators, policy predicates. Pursuing it elsewhere buys assertions on log lines |

Why **100% is the wrong goal**: the last stretch is dominated by equivalent mutants (unkillable by
definition) and by mutants whose only killing test asserts on incidental behavior — the exact
over-specification that produces Fragile Tests. A suite driven to 100% acquires
Overspecified Software and Sensitive Equality smells in trade for a number.

Set the bar by blast radius, not uniformly:

| Module class | Mutation-score floor |
|--------------|---------------------:|
| AuthZ predicates, crypto, money arithmetic, destructive operations | 90% |
| Core domain logic and state machines | 75% |
| Adapters, serializers, clients | 50%, with contract tests carrying the rest |
| Controllers, views, wiring | no floor; measure once for information |
| Generated code | excluded |

> For the smells a 100%-score chase introduces, see [test-smells-and-refactorings.md](test-smells-and-refactorings.md).

## Tooling By Stack

| Stack | Tool | Status / notes |
|-------|------|----------------|
| **Elixir** | `muzak` (open source, Devon Estes); `muzak_pro` (commercial, added diff-scoped runs and richer filtering) | **The weakest ecosystem of the four.** Verify current maintenance and Elixir/OTP compatibility before adopting; do not assume a recent release works on a current OTP. Plan for the manual fallback below |
| **JS / TS** | **Stryker** (`@stryker-mutator/core`) | Mature. Per-mutator config, `--since`, `--incremental`, HTML report, Jest/Vitest/Karma runners. The reference implementation for the ecosystem |
| **Python** | `mutmut`; `cosmic-ray` | Both work. `mutmut` is simpler to start (`mutmut run`, `mutmut results`, `mutmut show <id>`, `mutmut apply <id>` to reproduce a survivor in the working tree); `cosmic-ray` is TOML-configured, distributes work, and is easier to script. APIs have changed across major versions — read the version's own docs |
| **JVM (reference point)** | **PIT / pitest** | The most mature mutation tool in any ecosystem. Worth reading its operator documentation and its `scmMutationCoverage` / history-file design even if you write no Java — the other tools are converging on its model |
| **C / C++** | `mull` (LLVM IR-level, JIT-based, fast); `universalmutator` (regex-based, language-agnostic, no compiler integration needed) | `mull` requires matching your LLVM version; `universalmutator` is crude but works anywhere and is a reasonable first step. Run mutants under ASan/UBSan so memory-shaped mutants become killable |

### Manual fallback when tooling is absent (the Elixir case)

Do not skip adequacy measurement because the tool does not exist. Hand-mutate one critical module.

```
1. Pick the module with the worst blast radius (start with the authorization module).
2. Generate ~25 mutants by hand from the operator table above, weighted toward
   CBR, SDL, guard relaxation, and result-tuple swap.
3. For each: apply as a one-line edit, run only that module's test file, record
   killed/survived, revert with `git checkout -- <file>`.
4. Triage survivors with the decision tree. Log equivalents in the ledger.
```

A script makes this tolerable:

```bash
#!/usr/bin/env bash
# hand-mutate.sh <file> <line> <from> <to> -- apply, run, report, revert
set -euo pipefail
file=$1 line=$2 from=$3 to=$4
cp "$file" "$file.orig"
sed -i '' "${line}s/${from}/${to}/" "$file"
if mix test "${5:?test file}" >/dev/null 2>&1; then echo "SURVIVED  $file:$line  $from -> $to"
else echo "killed    $file:$line  $from -> $to"; fi
mv "$file.orig" "$file"
```

Twenty-five hand mutants on one module take an afternoon and routinely surface three to six real
assertion gaps. That is a better return than most weeks of test writing, and it is available today
regardless of ecosystem maturity.

## Worked Mini-Study

**Target:** `src/pricing/discount.ts`, 38 lines. **Suite:** 40 tests, 100% line coverage, 96%
branch coverage, runtime 1.4s. **Tool:** Stryker with the default TypeScript mutator set.

```typescript
export function discountFor(order: Order): number {
  if (order.subtotal <= 0) return 0;                                   // L2
  let rate = 0;
  if (order.subtotal >= 100) rate += 0.05;                             // L5
  if (order.customer.tier === "gold") rate += 0.10;                    // L6
  if (order.couponCode && isValidCoupon(order.couponCode)) rate += 0.15; // L7
  if (rate > 0.25) rate = 0.25;                                        // L8
  return round2(order.subtotal * rate);                                // L9
}
```

**Run 1:** 68 mutants generated, 0 no-coverage, 0 timeout.
Killed 62, survived 6 → mutation score **91.2%**. Coverage said 100%; six injected defects shipped.

| # | Mutant | Operator | Triage | Action |
|---|--------|----------|--------|--------|
| 1 | L5 `>= 100` → `> 100` | ConditionalBoundary | **Missing test case** — fixtures use subtotal 50 and 200 only | Add boundary test at exactly 100 |
| 2 | L8 `> 0.25` → `>= 0.25` | EqualityOperator | **Equivalent** — at `rate == 0.25` the clamp is a no-op | Ledger entry, no test |
| 3 | L6 `rate += 0.10` → `rate -= 0.10` | ArithmeticOperator | **Missing assertion** — gold test asserts `toBeGreaterThan(0)` | Assert the exact value |
| 4 | L7 `&&` → `\|\|` | LogicalOperator | **Missing test case** — no fixture has a present-but-invalid coupon | Add invalid-coupon test |
| 5 | L9 `round2(...)` → argument returned unrounded | MethodExpression | **Missing test case** — every fixture produces a whole number of cents | Add a case with a third decimal (subtotal 33.33, gold) |
| 6 | L2 statement deleted | BlockStatement | **Dead code** — `subtotal` is a branded positive type; no caller can reach it | Delete the guard (removes 2 mutants) |

**Actions taken:** 3 new tests, 1 assertion strengthened, 1 guard deleted, 1 ledger entry.
Test count 40 → 43; runtime 1.4s → 1.5s.

**Run 2:** 66 mutants (guard deleted), killed 65, survived 1 (the equivalent, #2).
Mutation score **98.5%**; corrected mutation score **100%** (65/65).

| Metric | Before | After |
|--------|-------:|------:|
| Tests | 40 | 43 |
| Line coverage | 100% | 100% |
| Branch coverage | 96% | 100% |
| Mutants | 68 | 66 |
| Survived | 6 | 1 |
| Mutation score | 91.2% | 98.5% |
| Corrected score | 91.2% | 100% |

Three things to take from this, in order of importance:

1. **Coverage did not move.** It was 100% before and 100% after, across a change that eliminated
   five real detection gaps. Coverage had no capacity to represent this improvement.
2. **The fixes were the tests that should have existed anyway** — a boundary, an invalid input, a
   rounding case, an exact-value assertion. Mutation testing did not invent work; it found the
   work that boundary-value analysis would have found if anyone had done it.
3. **100% corrected is attainable here only because the module is tiny and pure.** Do not
   generalize this number. On a 600-line service module with I/O, 75% is a good result.

> For the report format to publish these numbers in, see [../assets/mutation-testing-report-template.md](../assets/mutation-testing-report-template.md).
> For why the coverage number did not move, see [coverage-and-adequacy.md](coverage-and-adequacy.md).
> For the assertion and fixture smells that produce survivors, see [test-smells-and-refactorings.md](test-smells-and-refactorings.md).
> For scheduling the three mutation tiers alongside the rest of the suite, see [ci-test-orchestration.md](ci-test-orchestration.md).
