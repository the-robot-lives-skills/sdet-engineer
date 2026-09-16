# Coverage And Adequacy

Coverage criteria defined precisely, scored against one worked example so the difference between
them is arithmetic rather than vibes; then the ways coverage lies, the secondary metrics that
partially compensate, how to set targets that do not reward gaming, and per-stack tooling. Read
this before quoting a coverage number to anyone, before setting a coverage gate, and before
believing a suite is adequate because a dashboard is green.

Coverage is rungs 2-4 of the Adequacy Ladder. It measures *execution*, never *verification*.
Every coverage claim in this skill is required to travel with a mutation score.

## The Criteria, Precisely

Terms used consistently throughout:

- **Statement** — an executable statement in the source.
- **Decision** — a boolean expression controlling a branch (`if`, `while`, `case` guard, ternary).
- **Condition** — an atomic boolean operand inside a decision, containing no boolean operators.

| Criterion | Requirement | Subsumes |
|-----------|-------------|----------|
| **Function / entry** | Every function invoked at least once | — |
| **Statement** | Every statement executed at least once | function |
| **Line** | Every source line executed. An approximation of statement coverage that mis-scores multi-statement lines | ~statement |
| **Branch (decision)** | Every decision evaluates both `true` and `false` at least once | statement |
| **Condition** | Every condition evaluates both `true` and `false` at least once | *not* branch |
| **Condition/decision (C/DC)** | Condition coverage **and** decision coverage | branch, condition |
| **MC/DC** | C/DC, **plus** each condition shown to independently affect the decision outcome | C/DC |
| **Multiple condition (MCC)** | Every feasible combination of conditions in a decision | MC/DC |
| **Path** | Every feasible execution path through the routine | branch |
| **Loop** | Each loop exercised 0, 1, and >1 times (plus boundary/max where bounded) | — |

The one non-obvious relation: **condition coverage does not subsume branch coverage.** For
`if (a && b)`, the tests `(a=T, b=F)` and `(a=F, b=T)` cover every condition both ways while the
decision is `false` both times. This is why C/DC exists as a separate rung.

### One Function, Scored Under Each Criterion

```python
def alert_level(temp_c: float, humidity: int, override: bool) -> str:
    if (temp_c > 40 or humidity > 90) and not override:   # A or B, and C
        return "ALERT"
    return "OK"
```

Conditions: `A = temp_c > 40`, `B = humidity > 90`, `C = not override`.
Decision: `D = (A or B) and C`. Three conditions, N = 3.

| Criterion | Minimum tests | A concrete satisfying set |
|-----------|--------------:|---------------------------|
| Statement / line | 2 | `(45, 50, False) -> ALERT`; `(20, 50, False) -> OK` |
| Branch (decision) | 2 | same two — D is `true` then `false` |
| Condition | 2 | `(45, 95, False)` = A,B,C all T; `(20, 50, True)` = A,B,C all F |
| C/DC | 2 | the condition set above happens to also flip D — verify, do not assume |
| **MC/DC** | **4** | table below |
| Multiple condition (MCC) | 8 (2³) | every A/B/C combination |
| Path | 8 minus infeasible; with short-circuit evaluation, 5 distinct evaluation orders | — |

MC/DC set, with the independence pairs that justify each test:

| # | A | B | C | D | Justifies |
|---|---|---|---|---|-----------|
| T1 | T | F | T | T | — (anchor) |
| T2 | F | F | T | F | **A** independent: T1 vs T2 differ only in A, D flips |
| T3 | F | T | T | T | **B** independent: T2 vs T3 differ only in B, D flips |
| T4 | T | F | F | F | **C** independent: T1 vs T4 differ only in C, D flips |

As pytest:

```python
@pytest.mark.parametrize("temp,hum,ovr,expected", [
    (45, 50, False, "ALERT"),  # T1  A=T B=F C=T
    (20, 50, False, "OK"),     # T2  A=F B=F C=T  -> A independence vs T1
    (20, 95, False, "ALERT"),  # T3  A=F B=T C=T  -> B independence vs T2
    (45, 50, True,  "OK"),     # T4  A=T B=F C=F  -> C independence vs T1
])
def test_alert_level_mcdc(temp, hum, ovr, expected):
    assert alert_level(temp, hum, ovr) == expected
```

Note what none of these criteria caught: the boundary. `temp_c > 40` vs `>= 40` is invisible to
every row above. Boundary-value analysis and mutation testing catch it; coverage never will.

### Loop Coverage

Coverage tools report a loop body as covered after a single iteration. That is nearly worthless.
Beizer's minimum for a simple loop is 0, 1, 2, typical, and max-1/max/max+1 iterations.

```c
size_t count_tokens(const char *s) {
    size_t n = 0;
    while (*s) { if (*s == ',') n++; s++; }
    return n + 1;
}
```

Line coverage is 100% from `"a,b"` alone. The interesting cases — `""` (zero iterations,
returns 1), `","` (empty fields), a trailing comma, and a string at the buffer limit — are all
unmeasured by any coverage criterion. Treat loop-iteration counts as a hand-maintained checklist,
not a metric your tool produces.

## MC/DC In Depth

**Definition (DO-178C):** every point of entry and exit invoked; every decision taken all
outcomes; every condition taken all outcomes; and **each condition shown to independently affect
the decision's outcome**.

Independence is demonstrated by an **independence pair**: two test cases where the condition of
interest differs, the decision outcome differs, and all other conditions are held such that they
do not mask the effect.

Two accepted forms:

| Form | Rule | Notes |
|------|------|-------|
| **Unique-cause MC/DC** | All *other* conditions must be identical between the pair | The original, strictest reading. Impossible for expressions with a repeated condition (`(A and B) or (A and C)`) |
| **Masking MC/DC** | Other conditions may vary provided they are masked out and cannot influence the outcome | Accepted by DO-178C via CAST-10; required in practice for coupled conditions |

**Test count:** for a decision with N conditions, MC/DC is achievable with as few as **N+1** tests
and never requires more than 2N. Multiple-condition coverage requires 2^N. For a 10-condition
decision that is 11 tests versus 1024 — the entire reason MC/DC exists.

**Why Level A demands it.** DO-178C assigns Design Assurance Levels by failure severity; Level A
means a software failure is catastrophic. Structural coverage at Level A is MC/DC; Level B is
decision coverage; Level C is statement coverage. The criterion was chosen deliberately as the
strongest one whose cost grows linearly rather than exponentially with expression complexity.

**A short-circuit caveat.** In C, Python, Elixir, and JS, `and`/`&&` short-circuits, so some
condition values are never evaluated. Object-code and source-code MC/DC tooling disagree here;
llvm-cov's MC/DC instrumentation models the short-circuit semantics. Do not hand-derive MC/DC
tables for a language with short-circuit evaluation and assume the tool will agree.

**Where MC/DC is worth the cost outside avionics:**

| Worth it | Not worth it |
|----------|--------------|
| IEC 62304 Class C medical device logic, ISO 26262 ASIL D, IEC 61508 SIL 3-4 | Ordinary CRUD services |
| Authorization decision functions (`can?/3`, policy predicates) — a compound boolean whose wrong answer is a security incident | Anything you would rather cover with property-based tests over the full input domain |
| Feature-flag / kill-switch resolution logic guarding a rollout | Presentation logic |
| Financial eligibility and rate-selection predicates | Code where the conditions are not independent anyway |

For a compound predicate of 3-6 conditions in a security or money path, deriving the MC/DC table
by hand is roughly an hour and produces a test set that also reads as documentation of the rule.
That is the realistic non-regulated use.

## How Coverage Lies

The single most important section in this file. Each failure mode below has produced a green
100%-coverage dashboard over a suite that could not detect a defect.

### 1. Assertion-free tests score 100%

```javascript
// 100% line + branch coverage of alertLevel. Detects nothing.
test("alertLevel does not throw", () => {
  alertLevel(45, 50, false);
  alertLevel(20, 50, true);
});
```

The instrument counts executed lines. It has no concept of an expectation. **Any coverage number
from a suite whose assertion density has not been measured is unfalsifiable.**

### 2. Covered-but-not-verified

The subtler cousin. The test asserts *something*, just not the thing the line computes.

```elixir
test "applies the gold-tier discount" do
  order = build(:order, tier: :gold, subtotal: Decimal.new("100.00"))
  assert {:ok, priced} = Pricing.apply(order)
  assert priced.id == order.id            # covers the whole pricing pipeline
end                                        # verifies none of the arithmetic
```

Every line in `Pricing.apply/1` is covered. Change `* 0.90` to `* 0.09` and the test still passes.
This is what mutation testing exists to find; no coverage criterion can.

### 3. Coverage borrowed from the wrong layer

A single E2E test that walks a checkout flow lights up 60% of the codebase. That coverage is real
execution and near-zero diagnostic value: when it fails you learn "checkout is broken," not which
function regressed. **Report coverage per layer.** A module at 85% total but 12% from unit tests
and 73% from one E2E test is effectively untested for debugging purposes.

Practical detection: run the unit tier alone and diff the coverage report against the full run.
The delta is coverage you cannot localize.

### 4. Counting code nobody writes

Generated clients, protobuf stubs, Ecto schema modules, migrations, `deps/`, `_build/`,
`node_modules/`, `.pb.go`, GraphQL codegen output, Storybook stories. Including them inflates the
number; *excluding* them without saying so lets a team quietly exclude the hard parts too. Keep
the exclusion list in version control, review it in PRs, and require a comment per entry.

### 5. Partially-covered lines reported as covered

Line-granularity tools score `x = a if cond else b` and `result = risky() || default` as covered
after one execution. Multi-statement lines, chained ternaries, and `&&`-guarded calls are the
classic hiding places. Branch mode fixes some of this; Erlang/Elixir's `:cover` cannot, because
it is line-based only.

### 6. Unreachable-but-instrumented code

Defensive `else` clauses that no caller can reach show as uncovered forever, so teams add
`# pragma: no cover`. Now genuinely dead code is invisible to both coverage *and* review. Prefer
deleting unreachable branches over excluding them; if you keep the guard, test it directly by
calling the function with the "impossible" input.

### 7. The aggregate hides the distribution

87% overall can be 100% on the serialization helpers and 30% on the authorization module. A single
global percentage is the least informative way to present coverage data. Always report the
per-module distribution and the bottom decile.

## Assertion Density And Other Secondary Metrics

None of these prove adequacy. All of them cheaply detect the specific lies above.

| Metric | How to compute | Interpretation |
|--------|----------------|----------------|
| **Tests with zero assertions** | Count test bodies with no assertion call (AST or regex on `assert`/`expect`/`ASSERT_*`) | Should be ~0. Legitimate exceptions: "does not raise" smoke tests, which should be explicitly named as such |
| **Assertion density** | total assertions / total tests | 1-4 typical. **<1.5** suggests weak verification; **>6** suggests Eager Test — one test verifying several behaviors |
| **Assertion-to-covered-line ratio** | assertions / lines covered by that test file | Sharp detector for the E2E-borrowed-coverage case. A test covering 300 lines with 2 assertions verifies almost nothing per unit of runtime |
| **Coverage per test** | lines covered / number of tests | Rising over time means tests are getting broader, not deeper |
| **Uncovered-line churn** | lines changed in the last N releases that remain uncovered | The highest-value uncovered lines; churn correlates with defects |
| **Test-to-code ratio** | test LOC / production LOC | 0.5-2.0 typical. Useful only as a trend; a high ratio can mean duplication, not thoroughness |
| **Flake rate** | reruns needed / total runs | A suite at 3% flake has effectively lower coverage than reported, because failures are ignored |

Computing zero-assertion tests, generically:

```bash
# pytest: test functions whose body contains no `assert` and no `pytest.raises`
grep -rn --include='test_*.py' -A40 '^def test_' tests/ \
  | awk '/^.*def test_/{name=$0; body=""} /assert|raises|mock_calls/{body="y"} \
         /^--$/{if(body!="y") print name; body=""}'
```

For anything beyond a one-off, use an AST pass (Python `ast`, TS `ts-morph`, Elixir
`Code.string_to_quoted!/1` walking for `assert`/`refute`/`assert_receive`) — regexes miss
assertions inside helper functions, which is exactly the case worth distinguishing.

`# pragma: no cover` and its siblings deserve their own count. Track the number of exclusion
pragmas over time; a rising count is a coverage gate being routed around.

## Setting Targets

### Why a fixed global percentage is a bad gate

- It is satisfiable without assertions (see above), so it does not gate what it claims to gate.
- It applies the same bar to the payment authorizer and the string-formatting helper.
- It penalizes deleting dead code (coverage can drop when you remove a covered file's callers)
  and rewards adding trivially-covered code.
- Near the threshold, the cheapest way to pass is to test the easiest uncovered lines, which are
  by construction the least risky ones.
- It creates a cliff: a PR that legitimately adds a hard-to-test integration path fails the gate,
  so the author adds a pragma or a hollow test.

### What to gate on instead

| Mechanism | Rule | Why it works |
|-----------|------|--------------|
| **Ratchet** | Total coverage may not *decrease* vs the base branch (with a small epsilon, e.g. 0.1pp, for measurement noise) | Monotone improvement without ever setting a number someone has to hit |
| **Diff / patch coverage** | ≥80-90% of *lines added or changed in this PR* must be covered | Scoped to what the author controls; the practical primary gate |
| **Risk-weighted per-module floors** | Explicit targets per module in config, set by blast radius | Puts the number where the risk is, and makes the exceptions visible |
| **Bottom-decile watch** | Alert on modules in the lowest decile that also had recent churn | Directs effort at code that is both untested and changing |

Risk-weighted floors, in practice:

| Module class | Line floor | Branch floor | Also required |
|--------------|-----------:|-------------:|---------------|
| AuthN / AuthZ, crypto, money, data deletion | 95% | 90% | MC/DC on the policy predicate; mutation score ≥85% |
| Core domain logic | 90% | 80% | Mutation score ≥70% on the module |
| Adapters, clients, controllers | 70% | — | Contract tests at the boundary |
| Generated, schema, migration | excluded | — | Exclusion listed with a rationale comment |
| Dev tooling, scripts | no gate | — | — |

Diff coverage is the gate that survives contact with a real team: it is fair (the author is
responsible only for their own change), it ratchets automatically, and it fails loudly at exactly
the moment a reviewer is already looking. Set it at 80% and require an explicit override label —
not a config edit — to merge below it.

## Coverage Theater

The behaviors a percentage target reliably produces, and how to see them.

| Behavior | Signature in the repo | Detection |
|----------|----------------------|-----------|
| **Line-touching tests** | Tests named `test_constructor`, `test_getters`; bodies that instantiate and assert nothing, or assert `is not None` | Zero-assertion count; assertion density below 1.5 |
| **Pragma creep** | Growing `# pragma: no cover`, `/* istanbul ignore next */`, `# coveralls-ignore-start`, `LCOV_EXCL_LINE` | Count pragmas per release; require a reviewer for any new one (CODEOWNERS on the coverage config, plus a lint rule) |
| **Exclusion-list creep** | New globs in `coverageIgnore` / `omit` / `skip_files` | Diff the exclusion list in CI and comment on the PR when it grows |
| **Deleting the hard path** | An error branch or retry path disappears in a "cleanup" PR that also raises coverage | Review any PR where coverage rises while production LOC falls |
| **Assertion-free snapshot spam** | Hundreds of auto-generated snapshots, none reviewed | Ratio of snapshot files to hand-written assertions; snapshot churn per PR |
| **Testing the mock** | A test that stubs a collaborator, calls it, and asserts the stub was called with what the test just configured | Mutation testing kills nothing in the SUT; look for tests whose only assertions are on the double |
| **Coverage of `__repr__`/`inspect`/`to_string`** | Sudden coverage jumps from tests exercising serialization helpers | Coverage-per-test outliers |

The cleanest single check: **run mutation testing on the module whose coverage rose fastest last
quarter.** If the mutation score did not move with it, the coverage was theater.

## Tooling By Stack

### Elixir

```bash
mix test --cover                                   # OTP :cover, line-based, per-module summary
mix test --cover --export-coverage default         # for merging across partitioned runs
mix test.coverage                                  # merge exported results and report
mix coveralls.html                                 # ExCoveralls: per-line HTML
mix coveralls.github                               # CI reporter
```

`mix.exs` configuration:

```elixir
test_coverage: [
  tool: ExCoveralls,
  summary: [threshold: 80],
  ignore_modules: [~r/^MyApp\.Repo\.Migrations/, MyAppWeb.Telemetry]
]
```

**Limitation that matters:** Erlang's `:cover` is line/clause based. **There is no branch or
condition coverage in the BEAM tooling.** A multi-clause function with pattern-matched heads gets
useful granularity for free (each clause is separately counted), but `if a and b` inside one
clause is a single line. Compensate by preferring multiple function clauses with guards over
compound in-body booleans — it is idiomatic *and* it converts an unmeasurable decision into
measurable clauses. ExCoveralls adds reporting, thresholds (`coverage_options.minimum_coverage`),
`skip_files`, and per-file output; it does not add branch coverage.

> For ExUnit tags, partitioning, and the Ecto sandbox, see [stacks/elixir-exunit.md](stacks/elixir-exunit.md).

### JS / TS

Two providers with genuinely different semantics:

| Provider | Mechanism | Reports | Notes |
|----------|-----------|---------|-------|
| **istanbul** (`nyc`, `@vitest/coverage-istanbul`, Jest `coverageProvider: "babel"`) | Source instrumentation via Babel | statements, branches, functions, lines | Branch counts include ternaries, `??`, `&&`, default params. Slower; source-accurate |
| **V8 / c8** (`c8`, `@vitest/coverage-v8`, Jest `coverageProvider: "v8"`) | Native V8 coverage + source maps | block-based, mapped back to lines | Much faster, no instrumentation. Block coverage maps imperfectly to "branch"; expect different numbers from istanbul on the same code |

Do not compare a V8 percentage to an istanbul percentage and call it a regression.

```jsonc
// vitest.config.ts (excerpt)
coverage: {
  provider: "istanbul",
  reporter: ["text", "lcov", "json-summary"],
  exclude: ["**/*.stories.tsx", "src/generated/**", "**/*.d.ts"],
  thresholds: { lines: 80, branches: 70, autoUpdate: false }
}
```

Per-glob thresholds (Jest `coverageThreshold`, Vitest `thresholds.perFile` plus glob keys) are how
you implement risk-weighted floors without a custom script.

### Python

```bash
coverage run --branch -m pytest        # branch mode is not the default -- always pass it
coverage report --fail-under=80 --skip-covered
coverage html
coverage json -o coverage.json         # machine-readable, for custom gates
```

```ini
# .coveragerc
[run]
branch = True
source = myapp
dynamic_context = test_function        # records WHICH test covered each line
omit = */migrations/*, */generated/*

[report]
exclude_also =
    if TYPE_CHECKING:
    raise NotImplementedError
    @overload
```

`dynamic_context = test_function` is underused and high value: the HTML report then shows, per
line, which tests covered it. That turns "this line is covered" into "this line is covered by one
E2E test and nothing else," which is the distinction that matters. Note `exclude_also` *adds* to
the default exclusion list where `exclude_lines` *replaces* it.

### C / C++

GCC toolchain:

```bash
gcc --coverage -O0 -g -o app src/*.c        # = -fprofile-arcs -ftest-coverage
./app                                        # produces .gcda
gcov -b -c src/parser.c                      # -b: branch counts, -c: unconditional branch counts
lcov --capture --directory . --output-file cov.info --rc branch_coverage=1
genhtml --branch-coverage cov.info -o html/
```

LLVM toolchain, including MC/DC:

```bash
clang -fprofile-instr-generate -fcoverage-mapping -fcoverage-mcdc -O0 -g src/*.c -o app
LLVM_PROFILE_FILE=app.profraw ./app
llvm-profdata merge -sparse app.profraw -o app.profdata
llvm-cov report ./app -instr-profile=app.profdata
llvm-cov show ./app -instr-profile=app.profdata --show-mcdc --show-branches=count
```

`-fcoverage-mcdc` (LLVM 18 and later) gives source-level MC/DC without a commercial tool; it has
a limit on the number of conditions per decision, which is itself a useful design constraint —
if a decision exceeds it, extract a named predicate. For certification evidence packages, the
qualified tools are LDRA, VectorCAST, Rapita RVS, and Bullseye (Bullseye covers condition/decision,
not full MC/DC).

Note: `-O0` matters. Optimized builds merge and reorder basic blocks and produce coverage that
does not correspond to the source.

> For sanitizer builds, Ceedling, and CMock, see [stacks/c-cpp-unity.md](stacks/c-cpp-unity.md).

### Diff coverage tooling

| Tool | Works with |
|------|-----------|
| `diff-cover` | Any Cobertura/lcov/JSON XML report + git diff; language-agnostic despite the Python packaging |
| Codecov | Patch status check, per-flag (layer) coverage, carryforward for partitioned suites |
| Coveralls | Per-PR delta, ratchet enforcement |
| SonarQube | "Coverage on New Code" quality gate; the ratchet as a first-class concept |

Use **flags/contexts to separate layers** (unit, integration, e2e) so you can enforce a unit-tier
floor independently. That is the mechanism that defends against failure mode 3 above.

> For running coverage across partitioned CI shards and merging the results, see [ci-test-orchestration.md](ci-test-orchestration.md).

## The Bridge To Mutation Testing

Everything above measures which code *ran*. Nothing above measures whether a wrong answer would
have been noticed. The two questions are independent, and only one of them is what anyone
actually wants to know.

The pairing rule this skill enforces:

> **A coverage percentage may not be reported without a mutation score for the same scope.**

Coverage is the cheap, continuous, per-PR signal; mutation score is the expensive, periodic,
per-module signal that calibrates it. They fail in opposite directions and are diagnostic together:

| Coverage | Mutation score | Diagnosis |
|---------:|---------------:|-----------|
| High | High | The suite verifies what it executes. Spend effort elsewhere |
| High | Low | **Coverage theater.** Assertions are missing or weak. The most common real-world state |
| Low | High | Small, well-verified core with untested periphery. Often fine — check what the periphery is |
| Low | Low | Untested. At least the number is honest |

The "high/low" quadrant is the one this file exists to expose and the next file exists to fix.

> For generating, running, and triaging mutants, and for seeded-defect studies, see [defect-seeding-and-mutation-testing.md](defect-seeding-and-mutation-testing.md).
> For the smells that produce assertion-free and covered-but-unverified tests, see [test-smells-and-refactorings.md](test-smells-and-refactorings.md).
> For allocating coverage expectations across the pyramid, see [test-strategy-and-architecture.md](test-strategy-and-architecture.md).
> For a reporting template that pairs the two numbers, see [../assets/mutation-testing-report-template.md](../assets/mutation-testing-report-template.md).
