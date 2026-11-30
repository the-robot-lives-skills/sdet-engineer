# Static Analysis And Quality Gates

Static analysis as a verification technique that complements testing, and as a CI quality gate: what each class of analyzer proves without running the code, where it catches bugs tests structurally cannot, and how to wire it into a pipeline without training engineers to ignore it. Read this before enabling a linter as blocking, before arguing type coverage is "basically tests," or when a noisy gate is about to get `--no-verify`'d into irrelevance.

**Scope boundary.** This file is about the *technique* and its *gate mechanics* — what a tool proves, how to phase it in, how to keep it credible. Judgment-based human review of a diff (does this code make sense, is this the right abstraction) belongs to **code-auditor**. Pipeline mechanics — where a check runs, caching, parallelism, merge-queue behavior — belong to **devops-engineer** and `ci-test-orchestration.md`. The security-specific slice of static analysis (SAST, secrets scanning, SCA) is covered in `security-testing.md`; this file covers the general-purpose tooling and cross-links there rather than repeating it.

> For where a gate physically runs and how it interacts with merge queues, see [ci-test-orchestration.md](ci-test-orchestration.md).
> For SAST/DAST/SCA and dependency-audit gates, see [security-testing.md](security-testing.md).
> For mutation testing and defect seeding — the rungs above static analysis on the Adequacy Ladder — see [defect-seeding-and-mutation-testing.md](defect-seeding-and-mutation-testing.md).
> For coverage criteria and why a green analyzer is not adequacy evidence, see [coverage-and-adequacy.md](coverage-and-adequacy.md).
> For layer allocation and where analysis fits in overall strategy, see [test-strategy-and-architecture.md](test-strategy-and-architecture.md).
> For per-stack test tooling (as opposed to analysis tooling), see `stacks/*`.
> For judgment-based review of a diff, see **code-auditor**.
> For pipeline mechanics, caching, and container builds, see **devops-engineer**.

## The Analysis Spectrum

Ordered by rigor and cost. Each rung proves a narrower, stronger property over a wider set of paths than the rung below buys in flexibility.

| Technique | What it proves | What it cannot prove | False-positive profile | Adoption cost on an existing codebase |
|---|---|---|---|---|
| **Formatters** (Prettier, `mix format`, `black`, `clang-format`) | Byte-identical layout for a given AST | Nothing about behavior | None — deterministic, opinionated, no judgment calls | One commit; churns every file once, then free forever |
| **Linters** (ESLint, Credo, ruff, `-Wall`) | Syntactic and idiomatic patterns match a rule (unused var, shadowed name, banned API) | Whether the code does the right thing | Low-medium; rules vary — pattern-matching, not semantic | Low per-rule; high in aggregate if enabled all-at-once (see Ratchet) |
| **Type checkers** (Dialyzer, TypeScript, mypy/pyright) | Values flowing through a path are consistent with a declared or inferred shape | Whether the *value* is the right one — a type-correct wrong business rule passes | Depends on soundness mode: sound checkers (few) never false-flag correct code but may reject it for unprovability; unsound/gradual checkers (most) trade soundness for usability and can both miss real bugs and flag correct-but-unusual code | Medium-high; retrofitting types onto untyped code is the single largest line item |
| **Dataflow / taint analysis** (Semgrep, CodeQL, Sobelow) | A value from a tainted source reaches a sensitive sink without passing through a recognized sanitizer | Whether the sanitizer is *actually* correct, or whether the sink is reachable at runtime | Medium-high; sanitizer recognition is heuristic, alias analysis is approximate | Medium — mostly rule curation, runs on existing code with no annotation |
| **Abstract interpretation** (Infer, Frama-C's value analysis, `-fanalyzer`) | Properties hold over an over-approximation of all reachable states (e.g., no null deref, no buffer overflow on any path) | Precision — over-approximation means real false positives on code the analyzer can't model tightly | High without tuning; needs suppression discipline from day one | High — usually reserved for safety-critical or security-critical modules, not whole codebases |
| **Model checking / formal verification** (TLA+, Coq/Isabelle proofs, bounded model checkers on C) | Full state-space properties hold *exactly*, not approximately, for the modeled system | Whether the model matches the implementation (the abstraction gap) | Near zero on the model itself; all the risk moves into model fidelity | Very high — protocol/algorithm-scoped, never whole-codebase; see `model-based-testing.md` for the testing-side analog |

Reading the table: formatters and linters are cheap and near-universally worth enabling. Type checkers and taint analysis are worth it on any codebase past prototype size. Abstract interpretation and formal verification are targeted tools for the modules where a defect is unacceptable, not general hygiene.

## What Static Analysis Catches That Tests Do Not — And Vice Versa

Static analysis proves a narrow class of properties over **all** paths. Tests demonstrate arbitrary behavior over **specific** paths. Neither subsumes the other.

**Exclusive to static analysis:**
- A null/`nil` dereference on a path no test happens to exercise (rare input combination, an error branch nobody wrote a test for).
- An unreachable `case` clause after a refactor narrowed the input type — dead code that no test would ever fail on, because nothing calls it.
- A type mismatch introduced by a signature change three call sites away, none of which have a test that constructs the specific bad value.
- Use of a banned or deprecated API across an entire codebase in one pass, including files nobody is actively testing.
- Exhaustiveness of a `case`/`switch`/pattern match — proven for *every* member of a closed union, not just the ones a test happened to enumerate.

**Exclusive to tests:**
- A wrong business rule that type-checks perfectly: `discount = price * 1.1` when the requirement was a 10% *reduction*. Every type is correct; the value is wrong.
- Integration behavior — does the retry actually retry, does the transaction actually roll back, does the cache actually invalidate. No analyzer executes the system.
- Anything about timing, concurrency interleaving in practice (as opposed to a modeled race), or third-party service behavior.
- Regression protection tied to a specific historical incident — a test says "this exact input must never again produce this exact wrong output."

The complementarity is not symmetric in cost: a single type change can retire the *class* of bug a whole family of tests exists to catch (see next section), but no type system will ever catch a wrong constant.

## Type Systems As Tests

A type checker verifies **shape consistency**, not correctness of value. What it actually checks: every value flowing into a position is a member of the set that position declares acceptable, transitively, across the whole program (or the gradually-typed subset of it).

**Gradual adoption strategy** (TypeScript, Dialyzer with `@spec`, mypy):
1. Enable checking in **permissive mode** (`strict: false`, Dialyzer with only `:error_handling` and `:unmatched_returns`, mypy with no `--strict`) so the tool runs without blocking anything yet.
2. Type the **boundaries first** — function signatures at module edges, not internals. Boundary types catch the highest-value class of bug (wrong argument order, wrong shape from an API response) for the least annotation effort.
3. Turn on stricter flags **one at a time**, each gated by the Ratchet pattern below, starting with the cheapest-to-fix (`noImplicitAny` before `strictNullChecks`; `strictNullChecks` before `noUncheckedIndexedAccess`).
4. Retire `any`/`term()`/untyped escape hatches last, module by module, prioritized by churn (see Complexity and Churn Metrics).

**Illegal states unrepresentable — a worked example.** Before: a payment has independent `status: string` and `refundedAt: Date | null` fields, and three invariants are enforced only by tests:

```typescript
// Before: four independent fields, three invariants live only in test assertions
type Payment = {
  status: "pending" | "captured" | "refunded" | "failed";
  refundedAt: Date | null;
  captureId: string | null;
  failureReason: string | null;
};

// test_payment.ts — three tests exist purely to police the type's own invariants
test("refunded payment always has refundedAt set", () => { /* ... */ });
test("failed payment always has a failureReason", () => { /* ... */ });
test("pending payment never has a captureId", () => { /* ... */ });
```

After: a discriminated union makes the invalid combinations unconstructable —
the compiler now enforces what those three tests existed only to check.

```typescript
// After: the type system rejects the invalid combinations at compile time
type Payment =
  | { status: "pending" }
  | { status: "captured"; captureId: string }
  | { status: "refunded"; captureId: string; refundedAt: Date }
  | { status: "failed"; failureReason: string };
```

The three invariant tests are deleted, not skipped — there is no runtime state left for them to
catch, because the compiler rejects the construction of that state everywhere in the program, not
just at the one call site a test happened to cover. What remains to test is *behavior*: does
`refund()` actually call the payment processor, not whether the resulting object is well-formed.

## Per-Stack Tooling

### Elixir

| Tool | Checks | Notes |
|---|---|---|
| **Credo** | Style, readability, refactoring opportunities, some correctness (`Credo.Check.Warning.*`) | Config-driven strictness (`--strict`); cheap to enable fully on day one |
| **Dialyzer** (via **Dialyxir**) | Success typing — type errors it can *prove* will happen | **Success typing, not soundness**: Dialyzer only flags a call it can prove will *always* fail; it has a strong **false-negative bias** — a call that is *sometimes* wrong but sometimes right produces no warning. It complements tests rather than replacing them for that reason. |
| `@spec` discipline | Typespec coverage feeds Dialyzer's precision | Untyped public functions widen Dialyzer's blind spot silently; require `@spec` on public functions via Credo custom check, not convention alone |
| `mix format --check-formatted` | Formatting | Blocking, zero judgment, run in pre-commit |
| **Sobelow** | Phoenix-specific security static analysis (XSS, SQL injection via `Ecto.Adapters.SQL.query`, CSRF, mass assignment via `cast/3`) | Cross-links to `security-testing.md`; treat findings as SAST, triage like any SAST hit |

> For Dialyzer success typing depth, `@spec` idioms, and OTP-level typespec discipline, see **elixir-engineer**.

### JS / TS

| Tool | Checks | Notes |
|---|---|---|
| **ESLint (flat config)** | Syntactic patterns, import hygiene, React hook rules, accessibility lint (`eslint-plugin-jsx-a11y`) | Flat config (`eslint.config.js`) is the current format; legacy `.eslintrc` is deprecated upstream |
| **typescript-eslint, type-aware rules** | Rules that need the type checker (`no-unsafe-assignment`, `no-floating-promises`) | Materially slower (requires a full TS program build per lint run) — enable in CI, not on every keystroke in the editor |
| `tsc --noEmit` | Full type check without emitting output | The actual gate; ESLint's type-aware rules are a refinement on top, not a substitute |
| **Strict-mode flags** | `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride` | Enable individually per the Ratchet pattern; `strict: true` alone is four-plus flags bundled and will surface a wall of errors on a legacy codebase |
| **knip / depcheck** | Dead code, unused exports, unused dependencies | Report-only at first — cross-package re-exports produce false positives until entry points are configured correctly |

### Python

| Tool | Checks | Notes |
|---|---|---|
| **ruff** | Linting (supersedes flake8/pyflakes/isort in one binary), some autofix | Fast enough to run on every save; near-zero excuse not to enable broadly |
| **mypy / pyright** | Static typing over type hints | mypy is stricter-by-default philosophy, slower; pyright (via `basedpyright` for stricter defaults) is faster, better editor integration. Strictness levels: untyped → `--check-untyped-defs` → `--disallow-untyped-defs` → `--strict`. Adopt per-module via `mypy.ini` `[mypy-package.*]` overrides, not repo-wide flips |
| **bandit** | Security-focused static checks (hardcoded passwords, `eval`, weak crypto, `subprocess` shell=True) | SAST-class; report-only until the true-positive rate on your codebase is measured (see False Positives) |

### C / C++

| Tool | Checks | Notes |
|---|---|---|
| **Compiler warnings** (`-Wall -Wextra -Werror`, MSVC `/W4 /WX`) | Uninitialized use, signed/unsigned mismatch, format-string mismatch, unused results | **The cheapest, highest-value static analysis available — it is free, already running, and most of the value of dedicated C analyzers is duplicated here.** Turn warnings into errors before reaching for a separate tool. |
| **clang-tidy** | Style, modernization, bug-prone patterns (`bugprone-*`, `cert-*`), some clang-analyzer dataflow checks | Configurable check sets per directory via `.clang-tidy` — use this for the Ratchet's per-directory strictness |
| **cppcheck** | Additional dataflow-lite checks, out-of-bounds, memory leaks, independent of build system | Fast, low false-positive rate historically; a reasonable second opinion alongside clang-tidy |
| **scan-build / Clang Static Analyzer** | Path-sensitive dataflow — the abstract-interpretation rung for C/C++ | Slower, higher false-positive rate than clang-tidy's lint rules; run in a nightly tier, not on every PR |
| Sanitizers (ASan, UBSan, TSan) | **Dynamic**, not static — included here because teams conflate them | Cross-link: these are runtime instrumentation, covered in `stacks/c-cpp-unity.md` and `fuzz-testing.md`, not this file |

## Complexity And Churn Metrics, Used Honestly

| Metric | Definition | Honest use | Dishonest use |
|---|---|---|---|
| **Cyclomatic complexity** | Independent paths through a function (decision points + 1) | A rough proxy for how many test cases are needed for branch coverage; flag outliers for refactor-before-test | Treating a hard numeric ceiling (e.g. "must be ≤10") as a merge gate — it rejects legitimately simple dispatch tables and rewards obfuscated flattening |
| **Cognitive complexity** (SonarSource's metric) | Penalizes nesting and control-flow breaks more than raw branch count | Better correlates with "a human will misread this" than cyclomatic does | Same gating trap as cyclomatic if used as a hard ceiling instead of a ranking signal |
| **Function length** | Lines per function | A cheap smell trigger — long functions correlate with Eager Test's production-code sibling | Splitting a function purely to satisfy a line-count rule, producing indirection without cohesion |
| **Coupling / fan-in, fan-out** | Number of modules depending on / depended on by a module | High fan-in modules need proportionally more test rigor — a defect there is systemic | Used alone it says nothing about *risk*; a stable, well-tested high-fan-in module (a standard library) is fine |
| **Code churn** | Lines changed per file over a time window (`git log --numstat`) | Recent, frequent change correlates with incompleteness or unclear requirements — a leading risk indicator | Interpreted as "bad code" rather than "actively evolving code" — churn on a brand-new feature is expected and not itself bad |

**Churn × complexity is the single best cheap heuristic for "where do the bugs live."** Neither
metric alone is reliable — high complexity in stable, rarely-touched code is often fine (it was
gotten right once and left alone); high churn in trivially simple code is normal iteration. The
product flags the dangerous quadrant: complex code that keeps changing, which is exactly where
defects accumulate and existing tests fall out of sync with behavior.

```bash
# Churn: commits touching each file in the last 90 days, most-changed first
git log --since="90 days ago" --name-only --pretty=format: \
  | sort | uniq -c | sort -rn | head -30

# Then cross-reference against a complexity report (radon for Python, e.g.)
radon cc src/ -s -a -j > complexity.json
# Join on file path; rank by churn_count * mean_complexity descending
```

Use the ranked output directly to target test effort — the top of that list is where mutation
testing (`defect-seeding-and-mutation-testing.md`) and additional example-based coverage pay off
fastest, and where a risk-based layer allocation (`test-strategy-and-architecture.md`) should
weight unit-level rigor most heavily.

## Adopting Analysis On A Legacy Codebase: The Ratchet Pattern

Enabling a new rule repo-wide on day one produces thousands of pre-existing violations, which
either blocks all merges or gets `--no-verify`'d past immediately. The ratchet makes the gate
**monotonic**: it can never let the violation count increase, but it never demands fixing the past.

1. **Baseline.** Run the tool once, capture the full violation list to a checked-in file (ESLint:
   `.eslintbaseline.json` via `eslint-nibble` or a custom diff script; ruff: `--exit-zero` piped to
   a baseline file; Credo: `mix credo --format json > .credo-baseline.json`; a homegrown baseline is
   fine — it is just a set of `{file, rule, line}` triples).
2. **Gate only new violations.** CI runs the tool, diffs the current output against the baseline,
   and fails only on entries not present in the baseline. Existing violations are invisible to the
   gate until someone touches that code.
3. **Shrink-only baseline.** When a file's violations drop (someone fixed some incidentally), update
   the baseline down, never up — enforce this with a CI check that the new baseline is a subset of
   the old one for any file not intentionally exempted.
4. **Per-directory strictness.** New code and actively-maintained modules get the strict ruleset
   directly (no baseline exemption); legacy/vendored/generated directories keep the baseline
   mechanism or are excluded outright (see Generated and Vendored Code below). Config shape (ESLint
   flat config, clang-tidy, mypy overrides) all support directory-scoped rule sets natively —
   prefer that over a monolithic baseline file once the codebase is large enough to justify it.
5. **Incremental type adoption** follows the same shape: type the module being touched now to the
   target strictness, leave everything else alone, and let the ratchet — module-by-module conversion
   tracked as a checklist, not a single flip — do the work over months rather than in one PR that
   never lands.

The mechanism matters more than the tool: whatever the baseline format, the property that must
hold is **the gate can only get stricter, one file at a time, driven by real edits** — never a
big-bang cleanup PR that touches hundreds of files with no other purpose and produces a review no
one can meaningfully do.

## False Positives And The Credibility Budget

A gate's authority is a depletable resource. The failure sequence is always the same: a rule with
too many false positives gets **ignored** (engineers stop reading its output) → then **bypassed**
(`--no-verify`, `// eslint-disable-next-line` sprayed reflexively) → then **removed** (someone
finally deletes the check in a cleanup PR, and whatever real defects it caught go uncaught from
then on). The fix is upstream of any individual finding:

- **Measure the true-positive rate before making a rule blocking.** Run it in report-only mode for
  a real window (a sprint, a month) against real PRs; if less than roughly 80-90% of its findings on
  actual diffs are ones an engineer would fix unprompted, the rule is not ready to block merges —
  tune its config or downgrade it to advisory.
- **Suppression requires a reason, not a blanket ignore.** `# noqa` / `// eslint-disable` /
  `@dialyzer {:nowarn_function, ...}` with no comment is a silent debt. Require (via a lint rule on
  the suppressions themselves, where the tool supports it) a comment naming *why* — `# noqa: S105 —
  test fixture, not a real secret` — so a future audit can tell a real exemption from a shortcut.
- **Audit suppressions periodically.** An unreviewed suppression list is a second, unmaintained
  codebase that nobody applies scrutiny to. Put a periodic (quarterly is reasonable) review of the
  suppression list on the same cadence as dependency audits — grep for the suppression syntax,
  spot-check whether the reason still holds, delete stale ones.
- **A rule that never fires is not free.** If a rule has been enabled for months with zero real
  findings, either it is catching genuinely rare mistakes (fine, leave it) or it is redundant with
  another check (formatter overlap with a style lint is common) — periodically prune redundant rules
  to keep the ruleset legible.

## Gate Design: Block Or Report

| Decides | Blocking (fails the merge) | Report-only (visible, does not block) |
|---|---|---|
| Determinism | Deterministic given the same input | Any nondeterministic or judgment-laden output |
| Speed | Fast enough for the tightest blocking tier it runs in (see `ci-test-orchestration.md` tiers) | Can run in a slower, off-critical-path tier |
| False-positive rate | Measured and near-zero (see above) | Not yet measured, or inherently noisy |
| Triage burden per finding | Near-zero — the fix is usually mechanical | Non-trivial — requires a human to assess exploitability, relevance, or intent |

| Check | Typical placement |
|---|---|
| Formatting (`prettier --check`, `mix format --check-formatted`, `clang-format --dry-run -Werror`) | **Block** |
| Type errors (`tsc --noEmit`, mypy on typed modules, Dialyzer on ratcheted modules) | **Block** |
| Lint errors on the strict/ratcheted rule set | **Block** |
| Dead-code detection once entry points are configured (knip, unused-export rules) | **Block**, once false-positive rate is proven low |
| Complexity/churn trend | **Report** — a ranking signal for where to invest test effort, not a merge criterion |
| New-warning-count deltas from a noisy analyzer (scan-build, cppcheck on a large legacy tree) | **Report**, feeding a triage queue |
| Security scanners with real triage burden (SAST on a new codebase, dependency CVE scanners before they're tuned) | **Report** until the true-positive rate is measured, then promote high-confidence rule subsets to **Block** — see `security-testing.md` |

Decision rule: if a human must exercise judgment to act on a finding, or the check's false-positive
rate has not been measured, it reports. If the finding is deterministic, fast, and the fix is
mechanical, it blocks.

## Where Static Analysis Substitutes For Tests — And Where It Must Not

Static analysis legitimately substitutes for a test **only for properties it proves totally**:

- Exhaustiveness of a `case`/pattern match over a closed union — a compiler-enforced exhaustiveness
  check makes "did we forget a variant" tests permanently redundant, because it is checked on
  *every* compile, not just when a test author remembered to add a case.
- Null-safety under a genuinely strict, sound-for-that-property type system — if the type system
  cannot express `null`, a null-deref test for that path is testing something that cannot occur.
- Type-shape consistency at a boundary, as in the Payment example above — once the illegal state is
  unconstructable, the tests that existed purely to police it are dead weight, not missing coverage.

It **must not** substitute for a test where the analyzer only approximates the property (any
dataflow/abstract-interpretation finding — those catch candidates for a human or a test to confirm,
they do not themselves prove absence of the bug) or where the property is about *behavior* rather
than *shape* (does the discount calculate correctly, does the retry actually happen). Treating a
green analyzer run as adequacy evidence for *behavior* is a **rung-0 claim on the Adequacy
Ladder** — "the tool exists and ran," not "the behavior was verified." See `coverage-and-adequacy.md`
for the full ladder; static analysis sits alongside, not above, coverage rungs 2-4 — it is a
different axis of evidence, not a stronger version of the same one.

## Generated And Vendored Code

Both generated code (protobuf/gRPC stubs, ORM-generated schema modules, codegen from an OpenAPI
spec) and vendored code (a copied-in dependency, a forked upstream file) distort every metric in
this file if included honestly-unlabeled:

- **Complexity and churn metrics** get swamped — a single regenerated stub file can dominate a
  churn ranking on every commit that touches the schema, hiding the real signal.
- **Coverage and lint numbers** get diluted or gamed — generated code is usually either fully
  exercised trivially (inflating coverage%) or entirely untested (deflating it), neither of which
  reflects the hand-written code's actual state.
- **Static analysis findings** on generated code are almost always someone else's problem —
  fixing them means patching the generator, not the output, and a suppression at the point of
  generation is correct, not a shortcut.

Mechanics: exclude by directory convention (`**/generated/**`, `**/*.pb.go`, `vendor/`,
`node_modules/`) in every tool's config — linter ignore file, coverage config, complexity scanner,
churn script glob — and keep that exclusion list in **one place** referenced by all tools where the
tooling allows it (e.g., a shared `.testignore`-style manifest), so a new tool onboarding doesn't
silently re-include what the others exclude. Never exclude by "looks generated" heuristics alone —
require a generation marker (a header comment, a manifest) so an accidentally-hand-edited generated
file doesn't quietly escape every gate.

## Where Analysis Runs: Editor, Pre-Commit, CI

The same check has a different cost profile depending on where it runs, and putting a slow or
noisy check in the wrong place is the most common way a team trains itself to bypass its own gate.

| Location | Latency budget | What belongs here | What does not |
|---|---|---|---|
| **Editor / on-save** | Sub-second | Formatter, syntactic lint, non-type-aware rules | Type-aware lint rules, whole-program type check, taint analysis — too slow to run per keystroke without debouncing that makes results feel stale |
| **Pre-commit hook** | A few seconds | Formatter `--check`, lint on changed files only, `mix format --check-formatted` | Full-repo type check, whole-program dataflow analysis — anything whose runtime scales with repo size rather than diff size |
| **PR / merge-queue CI** | Minutes (see tiers in `ci-test-orchestration.md`) | Full type check, full lint (ratcheted), dead-code detection, Sobelow/bandit on changed packages | Nightly-only fuzz-derived static findings, full abstract-interpretation sweeps on a large legacy tree |
| **Nightly / weekly cron** | Hours | scan-build/Clang Static Analyzer full sweeps, complexity/churn trend reports, suppression-list audits, dependency CVE re-scans | Anything a merge is waiting on |

The rule of thumb: a check that scales with **diff size** can live as low (early) as its false-positive
rate allows; a check that scales with **repo size** belongs in CI or later, never in a hook that
blocks every commit. Type-aware lint rules are the most commonly misplaced check — teams enable
them in the editor, find it laggy, and conclude type-aware linting isn't worth it, when the actual
fix is running it only in CI.

## Worked Example: Ratcheted Lint + Type Gate On An Existing Service

Context: a five-year-old Node/TypeScript service, `strict: false`, ESLint on default rules only,
no CI gate beyond "the build compiles." Rollout:

1. **Baseline the current state.**
   ```bash
   npx eslint . --format json > .eslint-baseline.json
   npx tsc --noEmit --strict 2> .tsc-strict-baseline.txt || true
   ```
2. **Add the strict config, scoped, not repo-wide:**
   ```jsonc
   // tsconfig.json — base stays loose; new/touched code opts in per-directory
   { "compilerOptions": { "strict": false },
     "references": [{ "path": "./tsconfig.strict.json" }] }
   ```
   ```jsonc
   // tsconfig.strict.json — applied to src/payments/** and src/auth/** only,
   // the two directories ranked highest on churn × complexity
   { "extends": "./tsconfig.json",
     "compilerOptions": { "strict": true },
     "include": ["src/payments/**/*.ts", "src/auth/**/*.ts"] }
   ```
3. **Wire the ratchet into CI** (pseudocode over the real diff step):
   ```bash
   npx eslint . --format json > .eslint-current.json
   node scripts/ratchet-diff.js .eslint-baseline.json .eslint-current.json
   # exits non-zero only on violations absent from the baseline
   npx tsc -p tsconfig.strict.json --noEmit   # blocking, scoped directories only
   ```
4. **Rollout sequence:** week 1 ships the baseline + ratchet, blocking only *new* violations
   repo-wide, plus full strict-mode blocking on the two highest-risk directories. Weeks 2-8 expand
   `tsconfig.strict.json`'s `include` list one directory at a time, in churn×complexity order,
   each expansion its own PR that fixes exactly that directory's new strict-mode errors — never
   bundled with feature work. After each directory converts, its baseline entries are deleted
   (the shrink-only rule from the Ratchet section), so the baseline file's size becomes a visible
   burn-down metric.
5. **Re-measure, don't just trust green.** After the `src/payments` conversion, run mutation
   testing (`defect-seeding-and-mutation-testing.md`) on that directory before and after — the
   claim under test is "did tightening types let us delete redundant tests without losing
   detection power," and only a mutation-score comparison answers that, not the type checker
   passing.
