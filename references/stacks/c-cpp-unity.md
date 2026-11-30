# C/C++ Unity, CMock, and GoogleTest

Stack idioms for C and C++ testing: Unity (ThrowTheSwitch's C unit-test framework — not the game
engine, disambiguated below) with Ceedling and CMock, GoogleTest/GoogleMock for C++, the seam
techniques that make either possible in a language with no reflection, and the
coverage/sanitizer/fuzz workflows specific to compiled, memory-unsafe code. Read this after
`test-doubles-and-mocking.md` (Meszaros's taxonomy still applies — this file is the syntax and seam
mechanics) and before touching a legacy C module you're afraid to change.

**Disambiguation**: "Unity" here is [ThrowTheSwitch's Unity](https://www.throwtheswitch.org/unity)
— a single-header C unit-test framework paired with the CMock mock generator and the Ceedling
build/test runner. It has nothing to do with the Unity game engine. Every "Unity" below means the
test framework.

## Why C/C++ Testing Looks Different

Every technique here is a workaround for one of four gaps other stacks don't have:

- **No reflection.** You cannot enumerate a struct's fields or intercept a call by name at
  runtime, the way `unittest.mock` or Mockito do. Mocks must be **generated at build time** from a
  header (CMock) or built as literal alternate implementations (GoogleMock via virtual dispatch).
- **No runtime monkeypatching.** Nothing replaces `malloc` or a library call for one test only,
  the way `unittest.mock.patch` or Jest module mocks do. The only substitution points the *build*
  controls: which `.o` gets linked, which function pointer is installed, or `#ifdef`.
- **Manual memory management.** Any test exercising allocation is implicitly a memory-safety test.
  A suite that never runs under a sanitizer never invests the effort that actually catches
  use-after-free, overflow, and leaks — the defect classes unique to this stack.
- **Build-system coupling.** A "unit" is often a translation unit wired to a dozen headers by
  `#include`. Isolating it for a test means controlling exactly what compiles and links alongside
  it — why Ceedling's per-test build/link step is load-bearing, not incidental.

Link seams, function-pointer seams, and weak symbols are three different answers to "how do I
substitute a collaborator when I can't patch at runtime" — read the Seams section with that framing.

## Unity (ThrowTheSwitch)

```c
#include "unity.h"
#include "temperature_converter.h"

void setUp(void) { /* runs before every test — Fresh Fixture per test, no extra ceremony */ }
void tearDown(void) { /* runs after every test, even on failure — free what setUp allocated */ }

void test_celsius_to_fahrenheit_freezing_point(void) {
    TEST_ASSERT_EQUAL_INT(32, celsius_to_fahrenheit(0));
}
void test_celsius_to_fahrenheit_boiling_point(void) {
    TEST_ASSERT_EQUAL_INT(212, celsius_to_fahrenheit(100));
}
```

`setUp`/`tearDown` are required symbols (even empty) once building through Ceedling. There is no
built-in "once per file" hook — fake one with a static guard only if you truly need it, and be
suspicious of yourself for wanting it (General Fixture, `../test-smells-and-refactorings.md`).

### Assertion Macro Family

| Macro | Checks |
|-------|--------|
| `TEST_ASSERT_EQUAL_INT(expected, actual)` | Signed integer equality |
| `TEST_ASSERT_EQUAL_UINT32(expected, actual)` | Fixed-width unsigned equality |
| `TEST_ASSERT_EQUAL_MEMORY(expected, actual, len)` | Byte-for-byte buffer comparison |
| `TEST_ASSERT_EQUAL_STRING(expected, actual)` | NUL-terminated string equality |
| `TEST_ASSERT_FLOAT_WITHIN(delta, expected, actual)` | Float equality within tolerance — never `==` on floats |
| `TEST_ASSERT_EQUAL_INT_ARRAY(expected, actual, len)` | Element-wise array equality (also `_UINT8_ARRAY`, `_FLOAT_ARRAY`, ...) |
| `TEST_ASSERT_NULL` / `TEST_ASSERT_NOT_NULL` | Pointer nullity |

Every macro has a `_MESSAGE` variant — `TEST_ASSERT_EQUAL_INT_MESSAGE(200, resp.status, "expected
success on valid input")`. Use it whenever the bare failure ("Expected 200 Was 500") wouldn't tell
a 2am reader why the value mattered — Unity's answer to Assertion Roulette.

`TEST_IGNORE("reason")` skips a test visibly (own summary line) — for a test written ahead of the
implementation, never as a quiet way to leave a broken test in the suite.

### The Runner-Generation Problem

C has no test discovery — nothing enumerates `test_*` functions and calls them, because there's no
runtime reflection over symbols. Every Unity project needs a **generated `main()`** that calls each
test via `RUN_TEST`, wrapped in `UnityBegin`/`UnityEnd`. Hand-maintaining that runner per file is
exactly the bookkeeping a build tool should own — Ceedling's job.

## Ceedling

```
project/
├── project.yml
├── src/{temperature_converter.c,temperature_converter.h}
├── test/test_temperature_converter.c
└── build/           # generated: runners, objects, reports (gitignored)
```

```yaml
:project:
  :build_root: build
  :use_mocks: TRUE
  :use_test_preprocessor: TRUE
:paths:
  :source: [src/**]
  :test: [test/**]
:plugins:
  :enabled: [gcov, module_generator]
```

`ceedling test:all` discovers every `test/test_*.c`, generates a runner per file, and **links each
test file into its own executable**. This is what makes link seams (below) practical at scale: each
test binary pulls in only the production `.o`s its `#include`s demand, plus whichever
CMock-generated mock `.o` stands in for the rest — swap real module for mock per test file without
touching any other test's build.

## CMock

CMock reads a header and generates a compilable mock of every function it declares — the build-time
answer to "no reflection." Given `thermometer.h: int thermometer_read_celsius(void);`, Ceedling
auto-generates `mock_thermometer.h/.c` the moment a test `#include`s it:

```c
#include "unity.h"
#include "mock_thermometer.h"
#include "alarm.h"

void test_alarm_triggers_above_threshold(void) {
    thermometer_read_celsius_ExpectAndReturn(38);
    TEST_ASSERT_TRUE(alarm_should_sound());
}
```

| Call | Behavior |
|------|----------|
| `fn_Expect(args...)` | Expects exactly this call, once, in order; void return |
| `fn_ExpectAndReturn(args..., ret)` | Same, plus a return value |
| `fn_IgnoreArg_<param>()` | Don't check that one argument, still check the rest |
| `fn_Ignore()` | Allow any number of calls with any args — de-scope an incidental collaborator |
| `fn_ReturnThruPtr_<param>(val, size)` | Populate an out-parameter/pointer argument |
| `fn_Stub(callback)` | Replace the mock with a hand-written C function — full control, e.g. a stateful fake |
| `fn_StubWithCallback(callback)` | Same, invoked every call with access to the actual arguments |

**Call order**: CMock enforces strict order across `_Expect*` calls by default — a call out of
order fails immediately. Relax per-project via `:cmock: :enforce_strict_ordering: FALSE`, or call
`fn_Ignore()` for collaborators whose order doesn't matter to this test. Keep it strict wherever
"A before B" is the contract (lock before unlock, init before use).

**Design consequence**: CMock can only mock what's declared in a header, one mock per header — so
the only seam it gives you is a **header-scoped module boundary**. If a module's dependencies
aren't behind a narrow, named header interface, CMock cannot isolate it, full stop. This is direct
architecture pressure: teams that adopt Ceedling/CMock early tend toward cleaner module boundaries
for exactly this reason.

## GoogleTest / GoogleMock (C++)

```cpp
TEST(ShoppingCartTest, EmptyCartTotalsZero) {
    ShoppingCart cart;
    EXPECT_EQ(cart.Total(), 0);
}

class ShoppingCartFixture : public ::testing::Test {
protected:
    void SetUp() override { cart_.Add({"sku-1", 500}); }
    ShoppingCart cart_;
};
TEST_F(ShoppingCartFixture, AddingItemIncreasesTotal) {
    cart_.Add({"sku-2", 300});
    EXPECT_EQ(cart_.Total(), 800);
}
```

`TEST_F` gets a fresh fixture (and its `SetUp`) per test — Fresh Fixture by construction, same
guarantee as Unity's `setUp`.

```cpp
// Value-parameterized
class RoundingTest : public ::testing::TestWithParam<std::pair<double, int>> {};
TEST_P(RoundingTest, RoundsToNearestInt) {
    auto [input, expected] = GetParam();
    EXPECT_EQ(RoundToInt(input), expected);
}
INSTANTIATE_TEST_SUITE_P(Boundaries, RoundingTest,
    ::testing::Values(std::pair{0.4, 0}, std::pair{0.5, 1}, std::pair{-0.5, -1}));

// Type-parameterized
template <typename T> class NumericLimitsTest : public ::testing::Test {};
TYPED_TEST_SUITE(NumericLimitsTest, ::testing::Types<int16_t, int32_t, int64_t>);
TYPED_TEST(NumericLimitsTest, MaxIsGreaterThanMin) {
    EXPECT_GT(std::numeric_limits<TypeParam>::max(), std::numeric_limits<TypeParam>::min());
}
```

`TEST_P` collapses N near-identical bodies (equivalence partitioning made concrete, see
`../combinatorial-testing-oats.md`) into one body plus a data table; `TYPED_TEST` does the same
across types.

```cpp
using ::testing::ElementsAre;
using ::testing::HasSubstr;
EXPECT_THAT(ParseCsvRow("a,b,c"), ElementsAre("a", "b", "c"));
EXPECT_THAT(error_message, ::testing::AllOf(HasSubstr("timeout"), HasSubstr("retry")));
```

`EXPECT_*` records a failure and **continues**; `ASSERT_*` records a failure and **returns
immediately** from the enclosing function. Use `ASSERT_*` only for a precondition where continuing
would crash or cascade meaninglessly; `EXPECT_*` everywhere else so one failure doesn't hide the
next three.

**The trap**: `ASSERT_*` expands to a bare `return;`, so it **will not compile inside a non-`void`
helper**, and inside a `void` helper it only aborts that helper — not the calling test — which then
proceeds on bad state anyway. Keep assertion helpers `void` and let the caller check a result if it
needs to bail out of the test itself:

```cpp
void AssertValidResponse(const Response& r) {  // must stay void for ASSERT_* to compile here
    ASSERT_EQ(r.status, 200);
    ASSERT_FALSE(r.body.empty());
}
```

**Death tests**: `EXPECT_DEATH(ParseConfig("buffer_size=-1"), "buffer_size must be positive")`
forks a subprocess, expects it to abort/crash, and matches stderr against the regex. Use for
`assert()`/`abort()` contracts, never ordinary error returns. Death tests aren't safe to run
concurrently with other forking/threading tests — isolate them in a `*DeathTest` suite.

**Mock strictness**: default (`NaggyMock`, plain `MockPaymentGateway`) warns to stderr on
unexpected calls; `NiceMock<T>` suppresses the warning (incidental collaborator); `StrictMock<T>`
fails the test on any unexpected call (no undeclared interaction is acceptable here).

```cpp
EXPECT_CALL(gateway, Charge(500)).Times(1);              // exactly once (default if omitted)
EXPECT_CALL(gateway, Refund(_)).Times(0);                // never
EXPECT_CALL(gateway, Charge(_)).Times(::testing::AtLeast(1));
```

Same discipline as `../test-doubles-and-mocking.md`'s "mock commands, stub queries": `EXPECT_CALL`
is GoogleMock's Mock verb; use `ON_CALL(...).WillByDefault(...)` with no `Times` when the
collaborator only needs to answer, not be verified.

## Seams in C/C++

No reflection, no runtime patching — every seam below substitutes at **build** time instead.

**Link seams** — the most powerful C seam. The linker resolves an external symbol to whichever
`.o` provides it, so a test supplies its own by simply not linking the real one:

```c
/* test/test_scheduler.c links this instead of rtc_driver.o */
#include "rtc_driver.h"
time_t rtc_now(void) { return 1700000000; }  /* fixed, deterministic */

void test_scheduler_fires_at_fixed_time(void) {
    TEST_ASSERT_TRUE(scheduler_due(1700000000));
}
```

Works because the test binary's link line includes `scheduler.o` but not `rtc_driver.o` — this is
exactly what per-test-file linking (Ceedling, or a CMake target per test binary) makes practical.
CMock mocks are, under the hood, link seams that also auto-generate expectation-tracking code.

**Function pointers / vtables via a struct of callbacks** — the idiomatic C DI form, substituting
at the call site instead of the linker:

```c
typedef struct {
    int (*read_temp)(void);
    void (*log_event)(const char *msg);
} sensor_deps_t;

bool check_overheat(const sensor_deps_t *deps, int threshold) {
    if (deps->read_temp() > threshold) { deps->log_event("overheat detected"); return true; }
    return false;
}
/* test: sensor_deps_t deps = { .read_temp = fake_read_temp, .log_event = fake_log_event }; */
```

A hand-built Fake (`../test-doubles-and-mocking.md`), free at link time — the production caller
builds a real struct, the test builds a fake one, same function, no `#ifdef`. Prefer this over a
link seam when different tests need different substitute behavior; link seams give one substitute
per test binary, function pointers give one per call.

**Weak symbols** — `__attribute__((weak))` (GCC/Clang; no MSVC equivalent) marks a default that any
strong definition silently overrides at link time. Useful for a library's sane default (a panic
handler) that a test or board-support package overrides without touching the library. Failure mode:
silent-override surprises — if the override signature is wrong or the wrong TU is linked, the weak
default wins silently and the test passes for the wrong reason. Treat it as a seam of last resort
behind link seams and function pointers.

**Preprocessor seams** (`#ifdef TESTING`) — worst option, included anyway because it's common:

```c
int get_random_seed(void) {
#ifdef TESTING
    return 42;
#else
    return (int)time(NULL);
#endif
}
```

This compiles a *different binary* for test than for production — a passing test proves something
about a program that never ships. It also invites production logic to grow inside the same
conditional. Use only when no link seam or function pointer reaches the substitution point, and
treat any `#ifdef TESTING` found in review as a smell to design out.

**C++ specifics**: an abstract base with pure virtual methods gives C++ what function pointers give
C, at the cost of vtable indirection — standard interface-plus-DI. **Templates** as compile-time
polymorphism avoid the vtable but move the cost to the suite: a template is only instantiated (and
type-checked) for types actually used, so testing it means instantiating with test-only type
parameters, and heavily templated code trends toward larger, more repetitive test files
(`TYPED_TEST_SUITE` mitigates, doesn't cure). **"Make it virtual just for testing"** is a live
debate: adding `virtual` purely so a test can subclass and override weakens the production design
(loses devirtualization, signals a seam that doesn't otherwise exist) to buy testability. Prefer a
link seam or a narrow interface extracted at the natural collaborator boundary; reach for test-only
`virtual` as a last resort, not the default DI mechanism for new C++ code.

## Testing Legacy C

Feathers's playbook (`../test-smells-and-refactorings.md`) applies with C-specific tactics:

1. **Characterization tests first.** Before changing a function you can't safely modify, record
   *what it currently does* on representative inputs — not what it should do —
   (`TEST_ASSERT_EQUAL_MEMORY` against a captured golden buffer is the common form). A safety net,
   not a spec; expect to rewrite many once real behavior is understood.
2. **Break dependencies with a link seam before refactoring.** Extract the seam as a pure
   mechanical change, get characterization tests passing through it, *then* refactor. Seam-breaking
   and refactoring are separate commits.
3. **Sprout method/class** — write new behavior as a brand-new, fully-tested function called from
   one new line in the legacy function; the new code has a real suite, the untested bulk is untouched.
4. **Wrap method/class** — rename the old function, write a new function with the old name calling
   the renamed one plus new logic, and test the wrapper in isolation.

## Coverage

```bash
# gcov/lcov
gcc -fprofile-arcs -ftest-coverage -O0 -g src/*.c test/*.c -o test_runner && ./test_runner
lcov --branch-coverage --capture --directory . --output-file coverage.info   # branch cov needs the flag explicitly
genhtml coverage.info --output-directory coverage-html

# llvm-cov (clang, source-based — finer-grained than gcov's line/arc model)
clang -fprofile-instr-generate -fcoverage-mapping test/*.c src/*.c -o test_runner
LLVM_PROFILE_FILE="test.profraw" ./test_runner
llvm-profdata merge -sparse test.profraw -o test.profdata
llvm-cov report ./test_runner -instr-profile=test.profdata
```

Do not assume the default gcov invocation gives anything past line coverage (rung 2 on the Adequacy
Ladder in SKILL.md — see `../coverage-and-adequacy.md`).

**MC/DC** (rung 4) requires every condition in a compound boolean to independently affect the
decision, not just both branches to execute once. Tooling reality: `llvm-cov`/Clang gained native
MC/DC support (`-fcoverage-mc-dc`) — the practical open-source path today. Commercial tools (LDRA,
VectorCAST, Bullseye) remain the incumbents where audits expect them. MC/DC is a **regulatory
requirement**, not a voluntary bar, for DO-178C Level A/B avionics and ISO 26262 ASIL D automotive
— outside those domains, rung 5 (mutation score) is usually the better investment for the same
effort. Full criteria comparison: `../coverage-and-adequacy.md`.

## Sanitizers — Run Them Always, Not Occasionally

The single highest-value, lowest-effort quality intervention available to a C/C++ team. Build the
whole suite with sanitizers in CI as a matter of course:

```bash
clang -fsanitize=address,undefined -fno-omit-frame-pointer -g -O1 src/*.c test/*.c -o test_asan
clang -fsanitize=thread -g -O1 src/*.c test/*.c -o test_tsan          # separate binary
clang -fsanitize=memory -fPIE -pie -g -O1 src/*.c test/*.c -o test_msan  # needs MSan'd libc++ too
```

| Sanitizer | Catches | Cost | Notes |
|-----------|---------|------|-------|
| **ASan** | Buffer overflow, use-after-free/return, double-free | ~2x time/memory | Run on every CI build, no reason not to |
| **UBSan** | Signed overflow, misaligned access, invalid enums, shift UB | Near zero | Combine with ASan in one binary — nearly free to add |
| **LeakSanitizer** | Leaks at process exit | Free with ASan (Linux/macOS) | Runs automatically with ASan; disable explicitly for intentional-leak tests |
| **MSan** | Use of uninitialized memory | ~3x | Needs an MSan-instrumented toolchain/deps — heaviest setup cost |
| **TSan** | Data races, lock-order inversions | ~5-15x | Separate CI job scoped to concurrent code |

**Mutual incompatibility**: ASan and MSan cannot link into the same binary; TSan is also exclusive
with ASan. A realistic matrix: (a) optimized build for speed, (b) ASan+UBSan as the default gate on
every PR, (c) TSan scoped to concurrent code, (d) MSan only where the instrumented-toolchain
investment is affordable.

**Recommendation, stated plainly**: turning on ASan+UBSan in CI is the single change most likely to
catch real production defects before merge, for close to zero cost. A suite that has never run
under ASan is, for this stack, equivalent to a suite with no assertions — green, proving far less
than it looks like.

## Fuzzing

```c
// fuzz/fuzz_parse_header.c — this exact signature and name is the entire libFuzzer harness contract
#include <stdint.h>
#include <stddef.h>
#include "packet_parser.h"

int LLVMFuzzerTestOneInput(const uint8_t *data, size_t size) {
    parse_packet_header(data, size);  /* must not crash, leak, or UB on ANY byte sequence */
    return 0;
}
```

```bash
clang -fsanitize=fuzzer,address -g fuzz/fuzz_parse_header.c src/packet_parser.c -o fuzz_parser
./fuzz_parser corpus/ -max_len=4096 -timeout=10           # libFuzzer
afl-fuzz -i corpus/ -o findings/ -- ./fuzz_parser_afl @@  # AFL++, built with afl-clang-fast
```

Seed the corpus with real sample inputs, keep a project dictionary of magic bytes/keywords
(`-dict=`), and minimize + triage every crash (`-minimize_crash=1`) into a **permanent regression
test** — a fixed byte string replayed through the same parser in the normal suite — before closing
the finding. Full corpus/dictionary/CI workflow, AFL++ specifics, crash dedup: `../fuzz-testing.md`.

## Mutation Testing

Maturity lags Java/JS/Python considerably — no single dominant, maintained tool.

- **[mull](https://github.com/mull-project/mull)** — LLVM/Clang-based, operates on compiled IR;
  most actively maintained option, requires real Clang/LLVM build-integration comfort.
- **[universalmutator](https://github.com/agroce/universalmutator)** — language-agnostic,
  regex/text-based rather than AST-based; lower setup cost, coarser mutants and more false
  equivalents to triage as a direct consequence.

Be honest about it: real setup investment, real equivalent-mutant triage time
(`../defect-seeding-and-mutation-testing.md`), slower turnaround than the sanitizer or fuzzing work
above for the same hours. Worth doing on one high-risk, well-isolated module (a protocol parser, a
financial calculation) before it's worth doing suite-wide.

## Embedded and Cross-Compilation

Core discipline: **keep business logic free of hardware headers** so most of it runs, and is
tested, on the host — reserve on-target testing for code that actually touches hardware.

| Layer | Tests where | Why |
|-------|------------|-----|
| Business/protocol logic | Host, full Unity/GoogleTest + sanitizers + fuzzing | No hardware dependency if written correctly — most defects worth catching cheaply live here |
| HAL interface | Host, via a fake HAL | The HAL is the seam: production calls `hal_gpio_write()`, tests link a fake, target links real registers |
| HAL implementation | On-target or simulator/emulator | The part that genuinely can't be tested without real or emulated hardware |
| Full integration | Hardware-in-the-loop, or QEMU/Renode | Timing/interrupt behavior a host build can't reproduce |

Simulators: QEMU for many MCU/SoC targets (e.g. ARM Cortex-M machine models), [Renode](https://renode.io/)
for fuller peripheral and multi-node network simulation — both let CI run "on-target" integration
tests without physical boards. The enabling discipline: production code reaching the current time,
a GPIO pin, or a UART must go through a function the HAL owns, not inline register access — a
function-pointer or link seam applied at architecture time, not retrofitted later.

## Build-System Integration: CMake + CTest

```cmake
enable_testing()
add_executable(test_scheduler test/test_scheduler.c src/scheduler.c)
target_link_libraries(test_scheduler PRIVATE unity)
add_test(NAME SchedulerTests COMMAND test_scheduler)

include(GoogleTest)
add_executable(test_cart test/shopping_cart_test.cc src/shopping_cart.cc)
target_link_libraries(test_cart PRIVATE GTest::gtest_main)
gtest_discover_tests(test_cart)   # enumerates TEST/TEST_F cases as separate CTest entries
```

Run sanitizer configs as **separate CTest presets**, not extra flags on the default build:

```json
{ "configurePresets": [
  { "name": "asan", "cacheVariables": { "CMAKE_C_FLAGS": "-fsanitize=address,undefined -g -O1" } },
  { "name": "tsan", "cacheVariables": { "CMAKE_C_FLAGS": "-fsanitize=thread -g -O1" } }
]}
```

`cmake --preset asan && ctest --preset asan`, same for `tsan`, as distinct CI jobs — they can't
share a binary (see Sanitizers). Tiering and parallel CTest execution generally:
`../ci-test-orchestration.md`.

## Common C/C++ Test Smells

| Smell | What it looks like |
|-------|---------------------|
| Tests that only run on the target | No host-buildable path exists; every change needs a flash cycle to validate, so nobody runs the suite locally |
| `#ifdef TESTING` in production paths | Production and test compile different code — a passing test proves nothing about the shipped binary |
| Global/static state shared between tests | A `static` in the module under test persists across `test_*`/`TEST` calls in the same TU — order-dependent failures, Interacting Tests |
| Untested error paths | `malloc` failure, short reads, partial writes never exercised — usually fixable with a function-pointer seam around the call |
| Leaks that never fail the build | No LeakSanitizer/ASan in CI, so a slow leak ships silently until it OOMs in production |

## Symptom → Cause → Fix

| Symptom | Likely cause | Fix |
|---------|-------------|-----|
| Fails only in CI, never locally | Different sanitizer flags/optimization level between local and CI | Match compiler flags exactly; add the CI sanitizer config as a local CMake preset |
| Adding a test requires editing a dozen unrelated files | No header-scoped seam; tests pull in the whole build graph | Extract a narrow header interface CMock (or a hand-rolled fake) can stand behind |
| Mock and real implementation silently drift apart | Hand-written stub never regenerated after the header changed | Regenerate via CMock every build (Ceedling does this automatically); keep GoogleMock interfaces small so drift is visible in review |
| `TEST_ASSERT_EQUAL_INT` passes when it shouldn't on a float compare | Wrong macro family, implicit truncation hides intent | Use `TEST_ASSERT_FLOAT_WITHIN` with an explicit tolerance |
| Passes alone, fails in the full suite | Static/global state left dirty by a prior test in the same TU | Reset statics in `tearDown`, or eliminate the static in favor of a parameter |
| CI intermittently reports a crash with no repro | Uninitialized memory or a data race, invisible without instrumentation | Run under MSan and TSan, not just the plain build |
| "Compiled and passed" but crashes in production | Suite never runs under ASan/UBSan | Add ASan+UBSan as a required CI gate |
| Death test flakes under `ctest -j` | Death tests forking/threading alongside other concurrent tests | Isolate `*DeathTest` suites into their own serial CTest target |
| Fuzzer re-finds the same crash every run | Crash fixed without converting the input into a regression test | Minimize the crashing input and check it in as a literal byte-string test |

> For the double taxonomy underlying CMock/GoogleMock choices, see [test-doubles-and-mocking.md](../test-doubles-and-mocking.md).
> For coverage criteria and what each proves, see [coverage-and-adequacy.md](../coverage-and-adequacy.md).
> For fuzzing corpus management and crash triage in depth, see [fuzz-testing.md](../fuzz-testing.md).
> For mutation operators, equivalent mutants, and score interpretation, see [defect-seeding-and-mutation-testing.md](../defect-seeding-and-mutation-testing.md).
> For failure triage, bisection, and delta debugging, see [test-debugging-and-triage.md](../test-debugging-and-triage.md).
