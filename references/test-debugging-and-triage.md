# Test Debugging And Triage

How to go from a red build to a named cause and a correct action: the five-way triage taxonomy and its decision tree, the protocol for reproducing a CI failure locally, bisection and delta-debugging algorithms for narrowing a failure to its minimal cause, heisenbug technique, per-stack debugger tooling, and the bug-to-test discipline that keeps a fixed defect fixed. Read it when a build is red and you do not yet know why, when a failure will not reproduce on your machine, or when you have been debugging the same test for more than an hour.

> For the six flake causes, quarantine policy, and prevention rules, see [flaky-tests-and-determinism.md](flaky-tests-and-determinism.md).
> For the smells that make a failure unreadable (Obscure Test, Eager Test, Assertion Roulette, Mystery Guest), see [test-smells-and-refactorings.md](test-smells-and-refactorings.md).
> For CI reporting fields, sharding, and artifact retention that debugging depends on, see [ci-test-orchestration.md](ci-test-orchestration.md).
> For fixture-caused failures and per-test isolation, see [fixture-management.md](fixture-management.md).
> For minimizing a generated input with a shrinker rather than by hand, see [fuzz-testing.md](fuzz-testing.md).
> For the record to fill in per incident, see [../assets/flake-triage-log.md](../assets/flake-triage-log.md).

## Triage Taxonomy

The first question on any red build is *which of five things is this*, because the correct action differs completely and guessing wrong wastes the most time.

| Class | What it means | Correct action |
|---|---|---|
| **Real regression** | Production behavior changed and the change is wrong | Fix the production code. The test was right |
| **Stale expectation** | Production behavior changed and the change is *intended*; the test encodes the old contract | Update the test. Record why in the commit message — this is the only class where changing a test to green is legitimate |
| **Test defect** | Production behavior is unchanged and correct; the test asserts something false, or was always wrong and only now runs | Fix the test. Verify by checking out the pre-change commit and confirming the test's premise there |
| **Flake** | Outcome varies without a code change | Classify by cause, structural fix, quarantine with expiry. Never "rerun and merge" |
| **Environment failure** | The harness, runner, or dependency broke; the test never got a fair execution | Fix infrastructure. Do **not** touch the test |

### The tiebreaker that matters

**A test defect and a real regression look identical from outside**: both are "the test used to pass, now it fails, and the diff touches this area." The evidence that separates them is not in the test output — it is intent.

```
Did production behavior change?
├── No (test-only diff, or no diff at all) ──► Test defect, flake, or environment
│     ├── Fails deterministically at HEAD, and at HEAD~N too ──► Test defect (it was always wrong; ordering/config newly exposed it)
│     ├── Outcome varies across identical runs ──────────────► Flake  → flaky-tests-and-determinism.md
│     └── Failure is in setup/collection/install/runner ─────► Environment
└── Yes ──► Was the behavior change intended?
      ├── Yes, and the new behavior is correct ──────────────► Stale expectation: update the test
      ├── Yes, but the test caught an unintended side effect ► Real regression in the blast radius
      └── No / nobody can say ──────────────────────────────► Real regression. Default here
```

The default matters. When nobody can articulate why the behavior changed, treat it as a regression. "The test was probably too strict" is the sentence that precedes most shipped bugs.

### Evidence per class

| Class | Positive evidence |
|---|---|
| Real regression | Failure is deterministic; `git bisect` lands on a production-code commit; the assertion describes a behavior the PR did not claim to change |
| Stale expectation | The PR description or ticket states the behavior change; the failing assertion is exactly the old contract; other tests of the new behavior pass |
| Test defect | Failure reproduces on a commit *before* the change; or the test passes only under one specific order; or the assertion is tautological / mis-scoped once read carefully |
| Flake | Same commit produces both outcomes; failure correlates with seed, order, worker count, time, or runner |
| Environment | Failure occurs during install/collection/startup; error mentions network, disk, permissions, image, or toolchain; many unrelated tests fail together |

**The batch heuristic.** Count distinct failing tests and how related they are. One test failing = regression or test defect. Twenty unrelated tests failing = environment, almost always. Twenty *related* tests failing = a real regression in a shared component.

## Reproduction Protocol

Getting from a CI failure to a local reproduction is the step that most determines total debugging time. Do it in order.

### 1. Capture from CI, before the logs expire

| Capture | Why it is needed |
|---|---|
| Full test id (file + name) | The exact selector for a single-test rerun |
| Seed | Reproduces randomized order and generated inputs |
| Ordinal position and shard/worker id | Reproduces the order-dependent case |
| Complete failure output, not the truncated tail | Truncation hides the first failure, which is usually the causal one |
| Environment dump: `env`, language version, lockfile hash, image tag | The most common "won't reproduce" causes live here |
| Runner spec: core count, memory, disk free | Contention and exhaustion attribution |
| Per-test durations for the run | Spots exhaustion (durations climbing) vs logic |
| SUT logs / server output, not just the test's assertion | The cause is often visible in the SUT's own log line |
| Any artifacts: core dumps, screenshots, HAR, DB snapshot | Non-reproducible failures are debugged from artifacts or not at all |

If your CI does not emit these, fixing that is higher-leverage than debugging this failure. It is a one-time change that pays out on every future red build.

### 2. Replay locally, narrowing one variable at a time

```bash
# Same commit, same seed, same order — the whole run.
git checkout <sha>
mix test --seed 918273
pytest -p randomly --randomly-seed=918273
npx jest --seed 918273 --runInBand

# Then narrow: same seed, single file, then single test.
mix test test/billing/invoice_test.exs --seed 918273
pytest tests/billing/test_invoice.py::test_month_end -p randomly --randomly-seed=918273
```

Narrow *after* reproducing the full run, not before. Narrowing first destroys the order context that is frequently the cause.

### 3. When it will not reproduce locally

Work this checklist top-down; it is roughly ordered by hit rate.

| Difference | Check | Force it locally |
|---|---|---|
| Timezone | `TZ` in CI vs local | `TZ=UTC` / `TZ=Pacific/Chatham <cmd>` |
| Locale / encoding | `LANG`, `LC_ALL` — affects sorting, number and date formatting, casing (Turkish dotless i) | `LC_ALL=C`, `LANG=tr_TR.UTF-8` |
| CPU count | `nproc` vs local cores — drives default worker counts | `pytest -n 16`, `mix test --max-cases 32`, `taskset -c 0,1` to *shrink* |
| Memory | Runner RAM vs laptop; exit 137 = OOM kill | Run under a memory-limited container |
| Filesystem case sensitivity | macOS/Windows default case-insensitive, Linux CI case-sensitive | Case-sensitive volume, or a Linux container |
| Filesystem ordering | `readdir` order differs by FS; code that depends on it is nondeterministic | Reproduce in the CI container image |
| Path length / temp dir | Windows path limits; different `TMPDIR` | Set `TMPDIR` to a long path |
| Network | CI egress blocked/proxied; DNS differs; no IPv6 | Run offline; block the host in `/etc/hosts` |
| Clock skew / NTP | CI clocks step | `faketime`, or inject the clock |
| Dependency versions | Lockfile respected locally but not in CI, or a floating transitive dep | Diff the resolved dependency tree from the CI log against local |
| Environment variables | CI-only vars change code paths (`CI=true` disables colors, changes timeouts) | `CI=true <cmd>` |
| Container vs host | Different kernel, cgroup limits, ulimits, seccomp | Run the actual CI image locally |
| Root vs non-root | Permission-dependent behavior inverts under root | Match the CI user |
| Disk speed / free space | Slow or full disk changes timing and fails writes | Fill or throttle |

**The escape hatch.** When the checklist is exhausted, get a shell on the runner (`tmate`/SSH debug session, or a workflow step that re-runs the failure with maximum verbosity plus an artifact upload of every log and temp file). Debugging on the machine that reproduces it is always faster than modeling the machine that reproduces it.

## Bisection

### git bisect run for deterministic failures

```bash
git bisect start HEAD v2.4.0
git bisect run sh -c 'mix deps.get --quiet && mix test test/billing/invoice_test.exs --seed 0'
```

Rules that make it work:

- The script must exit **0 = good, 1 = bad, 125 = skip** (unbuildable commit). Returning 1 for a build failure lands the bisect on a compile error instead of the defect.
- Include dependency installation in the script; lockfiles change across the range.
- Pin the seed and any order-affecting flag so every step is measured identically.
- Verify the endpoints by hand first. A bisect over a range where "good" is not actually good is a guaranteed wrong answer, delivered confidently.

### Bisecting a flaky failure

A test that fails 20% of the time needs repetition to make each bisect step reliable. Choose `k` from the observed rate: to be ~95% sure a commit is good, `k ≥ ln(0.05)/ln(1-p)` — at `p = 0.2`, `k ≈ 14`.

```bash
#!/bin/sh
# bisect-flaky.sh — bad if ANY of K runs fails
K=${K:-14}
mix deps.get --quiet || exit 125
i=0
while [ $i -lt $K ]; do
  mix test "$TARGET" --seed $i || exit 1
  i=$((i + 1))
done
exit 0
```

Vary the seed per iteration (as above) rather than repeating an identical run — an identical run re-tests the same execution, not the same distribution. Note the asymmetry: "bad" is proven by one failure, "good" is only ever probable. Bisect results on flakes are hypotheses; confirm the landed commit by reverting it and running `k` more times.

### Bisecting when the test was added mid-range

`git bisect` breaks when the test does not exist on the older half. Two fixes:

1. **Carry the test.** Keep the test file outside the bisect: copy it to a temp path, and in the bisect script write it into the tree before running. The test now exists at every commit.
   ```sh
   cp /tmp/pinned_test.exs test/billing/invoice_test.exs
   mix test test/billing/invoice_test.exs || exit 1
   ```
   Only valid if the test compiles against the whole range — if the API it calls did not exist, it does not.
2. **Bisect the behavior, not the test.** Write a minimal script that exercises the production API directly and asserts the behavior. This works further back and is usually a five-line script.

Use `git bisect skip` sparingly; a long skip run produces a range, not a commit, and you finish by reading the range.

## Delta Debugging And Input Minimization

Zeller's **ddmin** finds a 1-minimal failing subset of a failing input: a subset where removing any single element makes the failure go away. Operationally:

```
ddmin(C, n):            # C = failing configuration (list), n = granularity, start n = 2
  split C into n roughly equal chunks c1..cn
  if any ci fails:                 -> recurse ddmin(ci, 2)              # narrowed to a chunk
  else if any complement C\ci fails-> recurse ddmin(C\ci, max(n-1, 2))  # removed an irrelevant chunk
  else if n < |C|:                 -> recurse ddmin(C, min(2n, |C|))    # increase granularity
  else:                            -> return C                          # 1-minimal
```

Cost is `O(|C|²)` tests worst case, typically far less. The three things that make a real run work: a **fast, reliable oracle** (a script that returns "fails / does not fail" in seconds, with no flake — if the oracle is flaky, minimize a deterministic proxy first), a **valid-reduction guarantee** (removing elements must keep the input parseable, or you get "fails because it is now malformed"), and **caching** of tested subsets.

Tools: `creduce`/`cvise` for C/C++ source, `shrinkray` and `picireny` for general/structured text, and the shrinkers built into Hypothesis, StreamData, fast-check, and QuickCheck for generated values — always prefer the built-in shrinker over hand-minimizing a generated counterexample.

### Applying it to three targets

| Target | `C` is | Oracle |
|---|---|---|
| Failing input | Bytes, lines, JSON keys, or AST nodes | Run the SUT on the candidate; fails? |
| Failing test *sequence* | The ordered list of test ids | Run that subset in that order; does the target test fail? |
| Failing configuration | The set of flags/env vars/feature toggles set | Run the suite under the candidate config |

### A practical minimization loop

```bash
#!/bin/bash
# minimize.sh — greedy line-removal; adequate for most inputs, weaker than ddmin.
IN=case.json
cp $IN best.json
changed=1
while [ $changed -eq 1 ]; do
  changed=0
  n=$(wc -l < best.json)
  for i in $(seq $n -1 1); do          # back-to-front: indices stay valid after deletion
    sed "${i}d" best.json > cand.json
    if ./oracle.sh cand.json; then     # exit 0 == still fails
      mv cand.json best.json; changed=1
    fi
  done
done
wc -l best.json
```

Greedy line removal is `O(n²)` and not 1-minimal in general, but it takes ten minutes to write and gets most inputs from thousands of lines to tens. Reach for ddmin or `cvise` when structure matters and greedy stalls.

### Minimizing a failing test sequence

This is the order-dependence case, and the sequence structure allows something better than ddmin: the target test is fixed, and only the prefix varies.

```
Input: order [t1..tN], target tB that fails in this order and passes alone.
P := [t1..tB-1]
while |P| > 1:
    L, R := first half of P, second half of P
    if run(L ++ [tB]) fails:  P := L; continue
    if run(R ++ [tB]) fails:  P := R; continue
    # Failure needs elements from both halves — fall back to ddmin over P.
    P := ddmin(P, 2, oracle = λS. run(S ++ [tB]) fails)
    break
Report: minimal polluting prefix P.
```

The bisect fast-path resolves single-polluter cases in `log₂(N)` runs, which is the overwhelming majority. The ddmin fallback handles the rarer two-polluter case (test A sets a flag, test C sets a counter, and only both together break B). Once `P` is minimal, the fix is in the ownership table in [flaky-tests-and-determinism.md](flaky-tests-and-determinism.md) — find what `P` leaks and stop leaking it.

## Heisenbugs

A heisenbug vanishes under observation. Recognize it when adding a log line, attaching a debugger, or building with `-O0` makes it disappear.

| Cause | Mechanism |
|---|---|
| Logging changes timing | I/O and formatting insert delay and a synchronization point, closing a race window |
| Debugger changes scheduling | Breakpoints serialize threads; single-stepping eliminates interleavings |
| Optimization level | `-O2` reorders, keeps values in registers, elides reads; `-O0` writes through to memory and hides the race |
| Uninitialized memory | Debug builds zero or poison what release builds leave as stack garbage |
| ASLR / allocator layout | Overflow lands on padding in one layout and on live data in another |
| Print flushing | An unflushed buffer makes the last output before a crash misleading about where it crashed |
| Compiler/UB | Undefined behavior is legitimately allowed to differ per build |

Techniques that do not perturb:

| Technique | Use |
|---|---|
| Ring buffer in memory, dumped on failure | Records the last N events with near-zero cost and no I/O in the hot path |
| Post-mortem from a core dump | `ulimit -c unlimited`, then `gdb ./test core` / `lldb -c core` — full state, zero runtime cost |
| Sanitizers as detectors, not tracers | TSan/ASan/UBSan report the race or overflow directly instead of perturbing and hoping |
| Deterministic record/replay | `rr record ./test && rr replay` (Linux/x86) makes the failure re-executable *and* reverse-debuggable |
| Hardware watchpoints | `watch -l *addr` in gdb; hardware watchpoints do not add instructions to the path |
| Static counters + assert | Increment a counter, assert at the end; cheaper and less perturbing than logging |
| Sampling profiler / eBPF | Observe from outside the process rather than instrumenting inside it |

For managed runtimes: BEAM `:dbg`/`:recon_trace` and `:erlang.trace` with a hard message cap; Node's `--cpu-prof` and async hooks; Python's `sys.setprofile` — all perturb less than a print inside a tight loop, but none are free. In every case, measure whether the technique itself changes the failure rate before trusting what it shows you.

## Observability Inside Tests

A failure message is read under time pressure by someone who did not write the test. Optimize for that reader.

A good failure output contains, in order:

1. **What was being verified**, in words — from the test name or the assertion message.
2. **Actual vs expected with a structural diff**, not two blobs. Long strings need character-level diffing; deep maps need key-path diffing.
3. **The seed and the order position**, so the run is reproducible.
4. **The relevant fixture state** — the ids and key fields of the entities involved, not the entire object graph.
5. **The tail of the SUT's own log** for the test, captured and printed only on failure (`capture_log` in ExUnit, `caplog`/`--show-capture` in pytest).

```elixir
assert {:ok, invoice} = Billing.issue(sub, now),
       "expected issue/2 to succeed for sub=#{sub.id} anchor=#{sub.anchor_day} now=#{now}"

assert invoice.due_on == ~D[2024-02-29],
       "leap-year month-end clamp; sub=#{sub.id} period=#{sub.period_days}d"
```

The two rules that carry most of the value: **assert on one thing per assertion** (Assertion Roulette makes a failure line ambiguous — see [test-smells-and-refactorings.md](test-smells-and-refactorings.md)), and **put the identifying context in the message**, because the object dump will be truncated and the ids will not.

A good failure message is worth more than a comment. The comment is read when someone opens the file; the message is read at the moment of failure, which is the moment it is needed. Where you were tempted to write `# this covers the DST case`, write that into the assertion message instead.

## Debugging By Stack

### Elixir / ExUnit

| Need | Tool |
|---|---|
| Interactive breakpoint | `require IEx; IEx.pry` in the test, run with `iex -S mix test` (needs `--trace` or a raised timeout, or the pry times out) |
| Which test is hanging | `mix test --trace` — serial, per-test names printed, timeouts disabled |
| Reproduce order | `mix test --seed 918273`; `--seed 0` disables randomization |
| Stop at first failure | `mix test --max-failures 1` |
| Isolate concurrency | `mix test --max-cases 1` (serial) vs a high `--max-cases` (stress) |
| SUT logs on failure only | `@moduletag capture_log: true`, or `ExUnit.CaptureLog.capture_log/1` |
| Rerun only what failed | `mix test --failed`; `--stale` for dependency-affected tests |
| Process/message inspection | `:observer.start()`, `:sys.get_state/1`, `:recon_trace.calls/2` with a call cap |
| Assert a message arrived | `assert_receive`/`refute_receive` with an explicit timeout — never `Process.sleep` then `assert` |

> For OTP-level debugging beyond tests, see **elixir-engineer**.

### JS / TS

| Need | Tool |
|---|---|
| Interactive debugging | `node --inspect-brk ./node_modules/.bin/jest --runInBand <file>`, attach Chrome DevTools or the editor |
| Isolate concurrency | `--runInBand` (Jest) / `--pool=forks --poolSize=1` (Vitest) — if it passes serially, it is a worker-isolation problem |
| Readable stack traces | Source maps enabled in the transform; otherwise line numbers point at compiled output |
| Reproduce order | Jest `--randomize --seed`; a custom `testSequencer` on older versions |
| Detect leaked handles | `jest --detectOpenHandles` — finds the unclosed socket/timer that makes the run hang |
| Fake timers | `jest.useFakeTimers()` + `advanceTimersByTime` — replaces every sleep-for-debounce |
| Network truth | MSW `onUnhandledRequest: 'error'` turns a silent real request into a loud failure |
| Only failed tests | `--onlyFailures` (Jest), `--changed` for affected files |
| Browser E2E | Playwright trace viewer (`--trace on`) — DOM snapshots, network, and console per step; Cypress `.debug()` and the time-travel log |

### Python / pytest

| Need | Tool |
|---|---|
| Drop into a debugger on failure | `pytest --pdb` (or `--pdbcls=IPython.terminal.debugger:TerminalPdb`) |
| Stop at first failure | `pytest -x`, or `--maxfail=3` |
| Rerun last failures | `--lf` (last failed), `--ff` (failed first, then the rest) |
| Neutralize order randomization | `-p no:randomly`; reproduce with `-p randomly --randomly-seed=N` |
| See captured output | `-s` (no capture) or `--show-capture=all`; `caplog`/`capsys` fixtures for assertions |
| Fixture resolution | `--setup-show` prints setup/teardown per test — the fastest way to see an unexpected session-scoped fixture |
| What will run | `--collect-only -q` |
| Isolate concurrency | Run without `-n`; if it passes, it is xdist isolation |
| Timing | `--durations=25` — surfaces the exhaustion signature (durations climbing through the run) |
| Local repeat | `pytest-repeat` (`--count=50`) or `pytest-flakefinder` to induce a flake on demand |

### C / C++

| Need | Tool |
|---|---|
| Interactive | `gdb --args ./unit_tests --gtest_filter=Invoice.MonthEnd`; `lldb -- ./unit_tests ...` |
| Post-mortem | `ulimit -c unlimited`; `gdb ./unit_tests core`; on Linux check `/proc/sys/kernel/core_pattern` (systemd-coredump captures via `coredumpctl`) |
| Segfault summary without a debugger | `catchsegv ./unit_tests` (glibc), or install a `SIGSEGV` handler that prints `backtrace()` |
| Memory errors | `-fsanitize=address,undefined` — ASan/UBSan reports **are** the debug output; read the allocation and free stacks, not just the crash site |
| Data races | `-fsanitize=thread`; 5–15× slower, so a dedicated job |
| Leak detail | `valgrind --leak-check=full --track-origins=yes` when ASan's origins are insufficient |
| Deterministic replay | `rr record ./unit_tests && rr replay` — reverse-continue to the write that corrupted the value |
| Isolate one test | `--gtest_filter=Suite.Case --gtest_repeat=100 --gtest_shuffle --gtest_random_seed=N`; Ceedling/Unity: run the single test file target |
| Build-dependent bugs | Reproduce at the CI optimization level; a bug at `-O2` that vanishes at `-O0` is UB or a race until proven otherwise |

Treat sanitizer output as first-class debug information rather than as a lint warning. An ASan report names the faulting access, the allocation stack, and the free stack — usually the entire investigation.

## Bug-To-Test Discipline

Every fixed defect gets a test that **fails before the fix and passes after**. The half people skip is the first half.

The ritual, in order:

1. Write the test against the **unfixed** code.
2. **Run it. Watch it fail.** Confirm it fails for the right reason — the assertion, not a compile error, missing fixture, or typo'd selector.
3. Apply the fix.
4. Run it. It passes.
5. **Revert the fix** (`git stash` the fix hunk, or `git checkout HEAD~1 -- src/thing.ex`). Run the test again. It must fail. Restore the fix.

Step 5 is the verification, and it catches three real failure modes:

| Failure mode | What step 5 reveals |
|---|---|
| The test does not exercise the fix at all | It passes with the fix reverted |
| The test passes for an unrelated reason | It passes reverted — the assertion is satisfied by something else |
| The fix and the test were written together and co-adapted | The test encodes the implementation, not the behavior |

When the fix has already landed (you are backfilling a test for an old bug), reproduce step 5 by checking out the pre-fix commit and running the new test against it. If that is impractical, use mutation testing to confirm the test kills a mutant in the fixed region — same guarantee, different mechanism.

> For proving a test detects the defect class rather than one instance, see [defect-seeding-and-mutation-testing.md](defect-seeding-and-mutation-testing.md).

**Write the regression test at the lowest layer that reproduces it.** A bug found via E2E often reduces to a unit-level input; put the permanent test there, where it is fast and precise, and keep the E2E only if the defect was genuinely in the integration.

## When To Stop Debugging And Change The Design

Time-box it. If you have been debugging one test for more than roughly an hour without a narrowed hypothesis, the problem is likely the test's design, not the bug.

Signals that the test is unfixable as written:

| Signal | What it means | Move |
|---|---|---|
| The fix is a sleep, a longer timeout, or a retry | The test asserts on timing it does not control | Introduce a synchronization signal, or drop to a layer where the operation is synchronous |
| Reproduction requires the full suite in a specific order | The test does not own its fixture | Per-test ownership; see [fixture-management.md](fixture-management.md) |
| Setup is longer than the assertion, and you cannot say what state it creates | Obscure Test / General Fixture | Extract a Creation Method; assert on a named, minimal fixture |
| The test breaks on every refactor that preserves behavior | It is coupled to structure, not behavior — usually over-mocked | Replace mocks with a fake at the boundary; see [test-doubles-and-mocking.md](test-doubles-and-mocking.md) |
| It cannot be run in isolation at all | There is no seam | Introduce one (Feathers: extract an interface, parameterize the constructor, extract a method and override) |
| Reproduction needs production data | The test depends on data it does not create | Build the specific fixture from a factory |
| Three people have failed to fix it | The cost has exceeded the value | Delete it and write a different test for the same behavior at a layer where it is expressible |

The last row is a real option and is under-used. A test's value is its ability to fail correctly; a test nobody can make fail correctly has negative value, and replacing it with a smaller, honest test at a different layer is a better outcome than a fourth debugging attempt.

> For choosing that layer, see [test-strategy-and-architecture.md](test-strategy-and-architecture.md).
