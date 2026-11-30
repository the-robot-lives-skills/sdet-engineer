# Test Smell Checklist

A per-file or per-module smell pass, organized by the six families in the smell catalog. Read one
test at a time, answer each "ask yourself" question by reading the code (not by guessing), and
check the box only when the answer is yes. Named refactorings map 1:1 to entries in
`test-smells-and-refactorings.md`.

## How to use this

1. Pick a file or module. Read every test in it once before checking any boxes.
2. Walk each family table below; check boxes for smells present.
3. Tally the scoring roll-up at the end.
4. Fix in the order given by "Fix Order," not top-to-bottom of this document.

> For the refactoring mechanics behind each name, see [../references/test-smells-and-refactorings.md](../references/test-smells-and-refactorings.md).
> For the pattern vocabulary these smells assume, see [../references/xunit-test-patterns.md](../references/xunit-test-patterns.md).

**File/module under review:** _______________________  **Date:** _______

---

## Evidence Log

Record each confirmed occurrence here as you check boxes below — this is what feeds the audit
worksheet's smell-count table and the Findings table.

| # | Smell | Family | File:line | Fixed? |
|---|---|---|---|---|
| 1 | | | | ☐ |
| 2 | | | | ☐ |
| 3 | | | | ☐ |
| 4 | | | | ☐ |
| 5 | | | | ☐ |
| 6 | | | | ☐ |
| 7 | | | | ☐ |

---

## Obscure Test

*Root cause: the reader cannot tell what's being tested or why without leaving the test method.*

| ☐ | Smell | Ask yourself | If yes → refactoring |
|---|---|---|---|
| ☐ | Eager Test | Does one test exercise more than one behavior/method under test? | Extract Method / split into one test per behavior |
| ☐ | Mystery Guest | Does the test depend on a file, DB row, or fixture not visible in the test itself? | Inline the fixture data or use a Creation Method with visible params |
| ☐ | General Fixture | Is setup building more data than this specific test needs? | Extract Setup Method scoped to just this test's needs |
| ☐ | Irrelevant Information | Does the test body include values that don't affect the outcome, distracting the reader? | Introduce Explanatory Variable / trim to relevant fields |
| ☐ | Hard-Coded Test Data | Are literal IDs/dates/strings in the assertion instead of derived from setup? | Use a Creation Method or reference the fixture's own return value |
| ☐ | Indirect Testing | Does this test reach the SUT through another object's API instead of calling it directly? | Test the SUT directly; give the collaborator its own tests |

## Conditional Test Logic

*Root cause: the test contains decision logic, so a bug can make the test pass by taking the
wrong branch instead of failing.*

| ☐ | Smell | Ask yourself | If yes → refactoring |
|---|---|---|---|
| ☐ | Flexible Test | Does the test contain `if`/`case`/loops to handle "whatever the SUT returns"? | Parameterize the test instead of branching inside it |
| ☐ | Conditional Verification | Is the assertion itself inside a conditional (so it can be silently skipped)? | Replace with an unconditional assertion per input case |
| ☐ | Production Logic in Test | Does the test recompute the expected value using the same algorithm as the SUT? | Hard-code the expected value from an independent source (oracle) |
| ☐ | Complex Teardown | Does teardown need branching to figure out what to clean up? | Automated Teardown scoped 1:1 with setup |

## Fragile Test

*Root cause: the test is coupled to something incidental to the behavior it claims to verify, so
unrelated changes break it.*

| ☐ | Smell | Ask yourself | If yes → refactoring |
|---|---|---|---|
| ☐ | Interface Sensitivity | Does an unrelated signature change break this test? | Depend on behavior, not incidental shape; introduce a seam |
| ☐ | Behavior Sensitivity | Does the test break when internal (non-contractual) behavior changes? | Assert on the public contract only |
| ☐ | Data Sensitivity | Does the test break when unrelated fixture data changes? | Isolate the test's own data (Fresh Fixture) |
| ☐ | Context Sensitivity | Does the test depend on environment, locale, timezone, or run order? | Inject the dependency explicitly (clock, locale) |
| ☐ | Overspecified Software | Does the test assert on internal calls/state that aren't part of the contract? | Loosen to a Spy or state assertion; stop mocking what you don't own |

## Erratic Test

*Root cause: the outcome depends on something other than the code under test — order, timing,
shared state — so pass/fail stops meaning anything.*

| ☐ | Smell | Ask yourself | If yes → refactoring |
|---|---|---|---|
| ☐ | Interacting Tests | Does this test's outcome depend on another test having run first? | Isolate shared state; Fresh Fixture per test |
| ☐ | Unrepeatable Test | Does re-running this test alone (twice) fail the second time? | Remove persisted side effects; deterministic teardown |
| ☐ | Test Run War | Does this test fail only under parallel execution? | Give each test its own resource namespace/port/row |
| ☐ | Nondeterministic Test | Does it call `now()`, `rand()`, or an unmocked clock/UUID generator directly? | Inject clock/seed; see flake taxonomy |
| ☐ | Resource Leakage | Does the test open a connection/file/process it never closes? | Automated Teardown |
| ☐ | Lonely Test | Does this test only pass when run in total isolation from the rest of the suite? | Find and remove the ambient shared state causing the conflict |

## Slow Test

*Root cause: the test pays for I/O, real time, or redundant setup it doesn't need to establish
the behavior under test.*

| ☐ | Smell | Ask yourself | If yes → refactoring |
|---|---|---|---|
| ☐ | General Fixture | Does setup build data unrelated to this test, just because a helper always does? | Extract Setup Method scoped per test |
| ☐ | Asynchronous Test | Does the test `sleep()` or poll a fixed interval to wait for async work? | Replace with an explicit wait-for-condition / event hook |
| ☐ | Too Many Tests | Does this file re-test the same code path with only trivial input variation dozens of times? | Consolidate via parameterization or property-based test |
| ☐ | Unnecessary Database Access | Does a pure-logic test go through the DB when an in-memory Fake would do? | Swap in a Fake or pure unit-level double |

## Assertion Problems

*Root cause: the assertion doesn't say what actually needs to be true, so a defect can pass right
through it.*

| ☐ | Smell | Ask yourself | If yes → refactoring |
|---|---|---|---|
| ☐ | Assertion Roulette | If this test fails, can you tell which assertion failed without a debugger? | Add assertion messages or split into named tests |
| ☐ | Missing Assertion | Does the test run code but assert nothing about the outcome? | Add the assertion — this test is currently a no-op |
| ☐ | Sensitive Equality | Does it assert on a full object/string dump instead of the fields under test? | Assert only relevant fields, or use a scoped approval test |
| ☐ | Redundant Assertion | Does it assert something already guaranteed by setup or a prior assertion? | Remove the redundant assertion |
| ☐ | Test-Free Test | Is this "test" actually just calling code with no assertion of any kind (a smoke call)? | Convert to a real assertion or delete |

---

## Scoring Roll-up

| Family | Smells found | Weight | Weighted score |
|---|---|---|---|
| Obscure Test | | ×1 | |
| Conditional Test Logic | | ×2 | |
| Fragile Test | | ×2 | |
| Erratic Test | | ×3 | |
| Slow Test | | ×1 | |
| Assertion Problems | | ×3 | |
| **Total** | | | |

*Weights reflect defect-detection impact: Assertion Problems and Erratic Test smells most directly
mean the suite is lying about coverage; weight accordingly if your context differs.*

## Fix Order

Priority heuristic — fix in this order regardless of which family scored highest:

1. **Assertion Problems** first — a test that asserts nothing or asserts the wrong thing gives false
   confidence; fixing it may reveal the module was never actually tested.
2. **Erratic Test** second — flaky/order-dependent tests erode trust in the whole suite and hide
   real failures under "just rerun it."
3. **Fragile Test** third — fixes here reduce refactoring-induced churn and unblock later cleanup.
4. **Conditional Test Logic** fourth — often co-located with Assertion Problems; fix together when found in the same test.
5. **Slow Test** fifth — improves feedback loop but rarely hides a correctness gap by itself.
6. **Obscure Test** last — readability matters, but fix it while you're already touching the test for another reason rather than as a standalone pass.

> Never refactor smells without a mutation-score baseline first — see [../references/defect-seeding-and-mutation-testing.md](../references/defect-seeding-and-mutation-testing.md).

---

## Appendix: grep/ripgrep patterns that mechanically flag likely smells

Verify each regex against your actual test file conventions before trusting the count.

| Signal | Elixir (ExUnit) | JS/TS (Jest/Vitest) | Python (pytest) |
|---|---|---|---|
| Tests with no assertion | `rg -U 'test .*? do\n(?:(?!assert|refute).)*?end' -P` | `rg -U 'it\(.*?=>\s*\{\n(?:(?!expect).)*?\}\);' -P` | `rg -U 'def test_.*?:\n(?:(?! {4}assert).)*?\ndef ' -P` |
| Tests over N lines | `awk '/test .* do/,/^  end/' file | wc -l` (per-test, verify script) | count lines between `it(`/`test(` blocks | count lines between `def test_` blocks |
| Conditional logic in test | `rg '\btest .*? do' -A20 \| rg 'if |case |cond do'` | `rg -A20 'it\(' \| rg '\bif \(\|switch \('` | `rg -A20 'def test_' \| rg '\bif |\bfor '` |
| Sleeps | `rg ':timer\.sleep\('` | `rg 'setTimeout\(|cy\.wait\(\d|sleep\('` | `rg 'time\.sleep\('` |
| Hardcoded IDs/dates | `rg '"[0-9a-f]{8}-[0-9a-f]{4}-'` (UUID literal) `; rg '~D\[' ` | `rg '"[0-9a-f]{8}-[0-9a-f]{4}-'` `; rg 'new Date\(20\d\d,'` | `rg '"[0-9a-f]{8}-[0-9a-f]{4}-'` `; rg 'datetime\(20\d\d,'` |
| Shared mutable module-level fixtures | `rg '^\s*@\w+\s*=' test/` (module attrs reused across tests) | `rg 'let \w+;' -B2 'describe\('` (outer-scope `let` mutated in tests) | `rg '^\w+\s*=\s*' tests/*.py \| head` (module-level mutable globals) |
