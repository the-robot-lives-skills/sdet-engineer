# Flaky Tests And Determinism

A flaky test is one whose pass/fail outcome varies without a change to the code under test or the test. This file gives the arithmetic that justifies fixing them, the six root causes with recognition signatures and structural fixes, the detection infrastructure that makes flake rate a measurable number instead of a feeling, and a prescriptive quarantine policy. Read it when the suite is red more often than the code is broken, when someone proposes adding a retry, or when you are designing a new suite and want to prevent the whole class.

> For triaging a single red build and reproducing it locally, see [test-debugging-and-triage.md](test-debugging-and-triage.md).
> For the named smells behind order dependence and contamination (Interacting Tests, Shared Fixture, Test Run War), see [test-smells-and-refactorings.md](test-smells-and-refactorings.md).
> For isolation strategies, transaction rollback, and per-test resource ownership, see [fixture-management.md](fixture-management.md).
> For sharding, parallelism, randomized-order configuration, and where flake data is collected, see [ci-test-orchestration.md](ci-test-orchestration.md).
> For seeded generators and shrinking as a source of *reproducible* randomness, see [fuzz-testing.md](fuzz-testing.md).
> For the per-incident record this file's policy assumes, see [../assets/flake-triage-log.md](../assets/flake-triage-log.md).

## Why Flakes Are Worse Than Failures

A deterministic failure is information: something is wrong, here. A flake is anti-information — it teaches the team that red does not mean broken. Once that lesson lands, every genuine regression gets one free pass through the gate, because the first response to red is "rerun it."

### The arithmetic that gets flake work funded

Independent per-test flake probability `p`, suite size `n`. Probability the suite is green:

```
P(all green) = (1 - p)^n
```

| Suite size | p = 0.1% | p = 0.5% | p = 1% |
|---|---|---|---|
| 100 | 90.5% | 60.6% | 36.6% |
| 500 | 60.6% | 8.2% | **0.66%** |
| 2,000 | 13.5% | 0.004% | ~0% |
| 10,000 | 0.005% | ~0% | ~0% |

At `p = 1%` and `n = 500`, `1 - 0.99^500 ≈ 99.3%` — the suite fails on essentially every run despite each individual test being "99% reliable." This is the single most useful number in the flake conversation, because engineers reason about per-test reliability and experience suite-level reliability, and the gap is exponential.

Invert it for a target. To hold suite green rate at `G` across `n` tests, the per-test flake ceiling is:

```
p_max = 1 - G^(1/n)
```

For a 2,000-test suite and a 95% green target: `p_max = 1 - 0.95^(1/2000) ≈ 2.6e-5` — one flake per ~39,000 test executions. That is the actual engineering standard, and it is why "just a little flaky" is not a category.

### The compounding costs

| Cost | Mechanism |
|---|---|
| Ignored red | Team stops reading failures; real regressions ship |
| Rerun spend | CI minutes multiply by the retry factor; a 3× retry on a 40-minute suite is 2 wasted hours per bad roll |
| Context switch | A developer pulled back to a merged PR pays the full re-load cost of the change |
| Erosion of the gate | Once retries are normalized, someone adds `retries: 5` and the gate stops gating |
| Masked defects | Real races, real time bugs, and real resource leaks look exactly like flake and get retried away |

The last row is the one people underweight. A concurrency flake in a test is frequently a concurrency bug in the SUT that only the test's timing exposes. Retrying it ships the bug.

## The Six Causes

SKILL.md lists five. Resource exhaustion is the sixth, and it is routinely misdiagnosed as concurrency because both correlate with parallelism.

### 1. Time

**Recognition signature.** Fails in a band rather than at random: near midnight UTC, on the 28th–31st, on DST transition weekends, on Feb 29, on the first run after a CI runner's clock syncs. Passes on rerun a minute later. The failure diff shows an off-by-one on a date, an unexpected `-1` in an hour field, or a duration that is 3600 s wrong.

**Deliberate reproduction.** Run the suite with the clock moved, not with the code changed:

```bash
TZ=Pacific/Chatham mix test          # +12:45, and DST-shifting
TZ=Australia/Lord_Howe pytest        # 30-minute DST offset
faketime '2024-02-29 23:59:58' ./run_tests.sh   # libfaketime
```

Adopt a house rule: CI runs at least one job under a hostile `TZ`. `Pacific/Chatham`, `Australia/Lord_Howe`, and `Asia/Kathmandu` catch the assumptions that `UTC` and `America/New_York` never will.

**Structural fix.** No ambient time. The SUT takes a clock; production passes the real one, tests pass a controlled one.

```elixir
defmodule Billing do
  # Clock is an injected function, defaulting to the real one at the call boundary.
  def next_invoice_date(sub, now \\ DateTime.utc_now()) do
    sub.anchor_day
    |> clamp_to_month(now)
    |> DateTime.add(sub.period_days * 86_400, :second)
  end
end

test "month-end anchor clamps in February" do
  now = ~U[2024-01-31 12:00:00Z]
  sub = %Sub{anchor_day: 31, period_days: 31}
  assert Billing.next_invoice_date(sub, now).day == 29   # 2024 is a leap year
end
```

**The bug class this exposes.** Injecting the clock does not just remove flake; it makes the interesting cases *reachable*. Month-end anchoring, DST-doubled and DST-skipped local hours, leap seconds smeared by NTP, and year boundaries are all untestable while `now()` is ambient. Every one of them is a real production incident somewhere.

**Monotonic vs wall clock.** Measure *durations* with a monotonic source (`System.monotonic_time/1`, `time.monotonic()`, `performance.now()`, `clock_gettime(CLOCK_MONOTONIC)`); stamp *events* with wall clock. Code that subtracts two wall-clock reads to get an elapsed time will produce a negative or wildly wrong duration when NTP steps the clock, and will do so on exactly one CI run in a thousand.

**Why `sleep` in a test is always a bug.** A fixed sleep encodes a guess about someone else's latency. It is simultaneously too short (flakes on a loaded runner) and too long (every run pays the worst case). A 200 ms sleep in 150 tests is 30 s of pure suite tax, forever. Replacements, in order of preference:

| Instead of `sleep` | Use |
|---|---|
| Waiting for an async result | An explicit synchronization signal — await the promise, receive the message, join the task |
| Waiting for an observable state change | Poll a predicate with a deadline (below) |
| Waiting for a background job | Run the job synchronously in test mode, or drain the queue and assert on the drained result |
| Waiting for a debounce/throttle | Inject the timer; advance it manually (`jest.advanceTimersByTime`, a test clock) |
| "It needs a moment to settle" | Find what "settle" means and assert on that condition. If you cannot name it, you do not have a test |

### 2. Randomness

**Recognition signature.** Fails roughly 1-in-N with no environmental correlation. The failure message contains a value nobody chose — a UUID, a shuffled list, a generated name with an apostrophe in it, a float near a boundary.

**Deliberate reproduction.** Impossible unless the seed was recorded. This is the whole discipline: an unrecorded random test failure is unreproducible by construction, which is why seed logging is non-negotiable, not a nicety.

**Structural fix.** No ambient randomness. Every generator is seeded from a value that is (a) chosen per run, (b) printed on failure, and (c) accepted as an input to re-run.

```python
# conftest.py — pytest-randomly does this for you; this is the shape when rolling your own.
import os, random, pytest

@pytest.fixture(scope="session")
def seed():
    s = int(os.environ.get("TEST_SEED", random.SystemRandom().randrange(2**32)))
    print(f"\nTEST_SEED={s}")          # printed on every run, not just failures
    return s

@pytest.fixture(autouse=True)
def _rng(seed, request):
    # Derive per-test so adding a test does not shift every other test's stream.
    random.seed(seed ^ hash(request.node.nodeid) & 0xFFFFFFFF)
```

Deriving the per-test seed from `seed XOR hash(test_id)` rather than consuming one global stream is the detail people miss. With a single shared stream, inserting a test anywhere reshuffles every subsequent test's inputs, and a seed from last week no longer reproduces anything.

**The distinction that matters.** Randomness in *inputs* is good — that is property-based testing, and its failures should shrink to a minimal reproducible case. Randomness in *expectations* is a defect: a test that computes its expected value with the same random draw as the SUT asserts nothing.

> For seeded generation, shrinking, and reproducing a generated counterexample, see [property-based-testing.md](property-based-testing.md).

### 3. Concurrency

**Recognition signature.** Passes with `--max-failures 1` / serial execution, fails under parallel run. Failure rate scales with runner core count. The error is a missing row, a stale read, a duplicate key, or a deadlock/timeout rather than a wrong computation. Frequently fails *only in CI*, because CI runners have different core counts than laptops.

**Deliberate reproduction.**

```bash
mix test --max-cases 32                 # force more concurrency than the machine has cores
pytest -n 16 --dist loadfile            # pytest-xdist
node --test --test-concurrency=16
stress-ng --cpu 8 &                     # add contention; then run the suite
```

Sanitizers turn probabilistic races into deterministic failures where the language supports it: `-fsanitize=thread` for C/C++, Go's `-race`. Use them in a dedicated CI job, not the main gate — TSan costs 5–15× runtime.

**Structural fix.** Eliminate shared mutable state; give each test exclusive ownership of every resource it touches.

| Shared thing | Per-test ownership |
|---|---|
| Database | Transaction-per-test with rollback (Ecto SQL Sandbox, pytest-django `--reuse-db` transactional), or per-worker schema/database |
| Named process / singleton | Start under the test's supervisor, register with a unique name, pass the pid |
| Temp files | `tmp_path` / `System.tmp_dir` + unique suffix; never a fixed `/tmp/test.db` |
| Ports | Bind port 0, read the assigned port back; never hardcode 8080 |
| Env vars | `monkeypatch.setenv` / `System.put_env` with restoration, or ban them and pass config |
| Module-level caches, ETS, `persistent_term` | Per-test table with a unique name, or explicit reset in setup |
| Clock/random global | Injected, per the above |

The rule that generalizes: **any global name is a race waiting for a second worker.** A test that names anything — a table, a process, a port, a file, a queue — must name it uniquely per test.

**What people get wrong.** Marking the test `async: false` (or `pytest.mark.serial`) "fixes" it by serializing. That is a mitigation with a permanent runtime cost, and it hides a real SUT race if the production code has the same shared state. Serialize only after establishing that the shared state is inherent to the test harness, not the system.

### 4. Order Dependence

**Recognition signature.** The outcome changes with `--seed`, with file ordering, or when a test is run alone (`mix test path/to/test.exs:42` passes, the full suite fails — or the reverse, which is worse: the test only passes *because* something earlier ran).

**Detection.** Randomize order in CI and record the seed. ExUnit randomizes by default and prints `Randomized with seed 123456`; pytest needs `pytest-randomly`; Jest needs `--randomize` (or a custom sequencer on older versions). Also run a **single-test isolation sweep** periodically: run each test file alone and diff results against the full-suite outcome. Tests that pass in the suite and fail alone are depending on someone else's setup.

**Finding the polluting pair.** Order dependence is nearly always a *pair* — test A leaves state that test B reads. Bisect the prefix:

```
Given: order [t1..tN] fails at tB.
1. Confirm: [tB] alone passes.  (If it fails alone, it is not order dependence.)
2. Binary search the prefix P = [t1..tB-1]:
     run first(P/2) + [tB].  If it fails, recurse on that half.
     If it passes, run second(P/2) + [tB]; recurse there.
3. Terminates at the minimal prefix — usually a single test tA.
```

This is delta debugging specialized to a sequence; the general algorithm and a script are in [test-debugging-and-triage.md](test-debugging-and-triage.md).

**Structural fix.** Whatever tA leaked, stop leaking it — see the ownership table above. Then add the negative test: assert in a global teardown that the shared surface is clean (no rows in the table, no registered process, no env var set).

**The load-bearing claim.** A suite that *requires* a fixed order does not have an ordering preference; it has a shared-state defect that ordering happens to paper over. Freezing the order is not a fix, it is a decision to keep the defect and forbid parallelism forever.

### 5. External I/O

**Recognition signature.** Failure text mentions a hostname, a timeout, a TLS handshake, a 429, or a 5xx. Correlates with time of day, or with a third party's incident page. Fails in batches — several tests at once, all touching the same dependency.

**Structural fix.** Test-owned boundary. Unit and integration tests hit an in-process stub or a local fake (Bypass, MSW, `responses`, WireMock); the real dependency is exercised by a separate, non-gating contract or smoke suite on its own cadence.

```javascript
// MSW: the boundary is HTTP, so stub HTTP — not the client module.
server.use(
  http.get('https://api.vendor.test/v1/rates', () =>
    HttpResponse.json({ usd: 1.0, eur: 0.92 }))
);
```

Stubbing at the protocol boundary rather than at your own client module keeps the client's own serialization, retry, and error-mapping logic under test. Stubbing the client module deletes that coverage.

**What this trades away.** Every stub is a claim about the vendor's behavior that can silently go stale. The stub does not fail when the vendor changes; only a contract test does.

> For keeping stubs honest against the real dependency, see [contract-and-integration-testing.md](contract-and-integration-testing.md).
> For choosing between stub, fake, spy, and mock at a boundary, see [test-doubles-and-mocking.md](test-doubles-and-mocking.md).

### 6. Resource Exhaustion And Environment

The commonly misdiagnosed one. It looks like concurrency (correlates with parallelism), like external I/O (connection errors), and like time (test durations balloon), but the fix is different: the suite is asking for more of something than the box has.

| Exhausted resource | Signature | Fix |
|---|---|---|
| Ports | `EADDRINUSE`; worse under `-n auto`; hardcoded port in the test | Bind port 0, read back the assigned port |
| TIME_WAIT sockets | `EADDRNOTAVAIL` late in a long suite after many short-lived connections | Reuse connections; reduce per-test client construction |
| File descriptors | `EMFILE`, "too many open files", failure count grows monotonically through the run | Close in teardown; audit for unclosed streams/sockets; raise `ulimit -n` only after auditing |
| DB connections | Pool checkout timeout; scales with `workers × pool_size` | Size pool = `workers × per-test-max`; assert it fits `max_connections` |
| Memory / OOM-kill | Test process vanishes with no output; exit 137; only in CI (smaller runner) | Cap fixture size; find the leak; bound worker count |
| Disk | `ENOSPC`; late-suite failures; passes after a runner recycle | Clean temp dirs in teardown; check runner disk in CI preflight |
| Inotify watchers | Watcher-based dev servers fail to start under parallelism | Raise `fs.inotify.max_user_watches`, or do not run watchers in tests |
| CPU contention | Timeouts only, no logic errors; fails when another job shares the runner | Remove wall-clock-sensitive assertions; raise timeouts *and* remove the sleep that made them necessary |

**The diagnostic that separates this from concurrency.** Resource exhaustion failures usually get *worse as the run progresses* (descriptors, disk, TIME_WAIT accumulate) and affect *whichever test happens to be running* rather than a specific pair. Concurrency flakes hit the same test repeatedly and do not correlate with position in the run. Record test *duration* and *ordinal position* in your CI test report and this distinction becomes visible in one query.

## Async And Eventual Consistency

Most "just add a sleep" situations are really "assert on a settled state."

**Polling with a deadline, done right.** The four properties: a hard deadline, a short interval, a *final* assertion that produces a real diff, and a timeout message that says what was being waited for and what the last observed value was.

```elixir
defp eventually(fun, timeout \\ 2_000, interval \\ 25) do
  deadline = System.monotonic_time(:millisecond) + timeout
  do_eventually(fun, deadline, interval, nil)
end

defp do_eventually(fun, deadline, interval, _last) do
  try do
    fun.()                                    # the real assertion runs here
  rescue
    e in ExUnit.AssertionError ->
      if System.monotonic_time(:millisecond) < deadline do
        Process.sleep(interval)
        do_eventually(fun, deadline, interval, e)
      else
        reraise e, __STACKTRACE__             # final failure is the real assertion diff
      end
  end
end
```

Re-raising the underlying assertion (rather than raising "timed out after 2000ms") is what makes the failure debuggable: you get the actual-vs-expected diff from the last attempt, not a bare timeout.

**Prefer a signal to a poll.** Polling is the fallback when you cannot observe completion directly. If you can, subscribe: `assert_receive {:job_done, id}, 1_000` in Elixir, `await` the promise in JS, block on a `threading.Event` in Python. A signal is exact, has no interval tax, and cannot pass on a stale-but-coincidentally-correct read.

**Assert on settled state, not on a timing window.** `assert elapsed < 100` and `assert length(events) == 3` after a fixed wait are both timing-window assertions and both flake. Settled-state equivalents: assert the terminal status (`:completed`), assert the invariant (`total == sum(parts)`), assert the final count *after* an explicit drain (`Oban.drain_queue/1`, `await queue.join()`).

**The eventual-consistency trap.** Polling on a read-replica or a search index will pass when the write reaches *any* replica. Poll on the specific consistency guarantee you need, or force the read to the primary in tests.

## Detection Infrastructure

Flake rate is a metric or it is a mood. The infrastructure has four parts.

### Rerun-and-compare

On a red build, re-run only the failed tests, in isolation, on the same commit.

| Outcome | Classification |
|---|---|
| Fails again, same message | Likely a real failure |
| Passes on rerun | Flake candidate — record it, do not clear the build silently |
| Fails with a *different* message | Almost certainly resource/environment, not logic |

This is a *detector*, not a gate. Wiring it to auto-pass the build is how retry culture starts. Emit an event; keep the build red.

### Per-test flake-rate tracking

The minimum record per test execution, on every run:

| Field | Why |
|---|---|
| Stable test id (file + fully qualified name) | Join key across runs; must survive renames or you lose history |
| Outcome, duration | The metric and the exhaustion signal |
| Seed | Reproduction |
| Ordinal position in the run, and worker/shard id | Order-dependence and contention attribution |
| Runner identity (image, core count, memory) | Environment attribution |
| Commit SHA, branch, whether it was a rerun | Distinguishes regression from flake |
| Language/dependency versions | Catches "flaky since the upgrade" |

Flake rate for a test over a window: `reruns_that_flipped / total_executions`, or on trunk, `failures_on_commits_that_were_green_before_and_after / executions`. Both are approximations; pick one and hold it stable rather than switching definitions and losing the trend.

Off-the-shelf collectors exist (JUnit XML into most CI systems, `pytest-flakefinder` for local induction, Datadog/BuildPulse/Trunk-style flake dashboards). Rolling your own from JUnit XML plus a table is a day of work and sufficient.

### Deliberate flake induction

Do not wait for flakes to show up on trunk. Run a nightly job that:

1. Runs the suite `k` times (5–20) with a different random seed each time.
2. Runs the suite at 2× the normal worker count.
3. Runs one pass under a hostile `TZ` and one under a fixed pathological seed set.
4. Diffs the per-test outcomes and files anything non-constant.

This finds flakes before they train the team, and it attributes them to the commit that introduced them rather than to the unlucky PR that hit them.

### What you need to attribute a flake

If you cannot answer *test id, seed, order position, worker, runner, duration* for a failure, you cannot attribute it, and every flake investigation restarts from zero. Collecting these is a one-time CI reporting change and it is the highest-leverage flake work available.

## Quarantine Policy

Quarantine is a **time-boxed loan against the suite's credibility**, not a landfill. Be prescriptive:

| Rule | Detail |
|---|---|
| Quarantined tests still run | Excluding them entirely loses the signal and lets the underlying defect rot silently |
| They report, they do not block | Results go to the dashboard; the merge gate ignores them |
| Every quarantined test has a named owner | A team is not an owner; a person is |
| Every quarantined test has an expiry date | Default 14 days; 30 for a cross-team dependency |
| Every quarantine has a linked defect | With the failure signature and the flake class from the six above |
| At expiry: fix or delete | Never "extend." A test nobody will fix in 30 days is a test nobody believes in — deleting it is honest; leaving it is not |
| Quarantine entry requires the same review as production code | It is a change to the gate |

Mechanics per stack: ExUnit `@tag :quarantine` with `--exclude quarantine` on the gate and a separate reporting job; pytest `@pytest.mark.flaky` with a marker-filtered gate; Jest/Vitest a `describe.skip` is *wrong* here (it stops running) — use a tag/project split so the test still executes.

**Counter-policy for quarantine growth.** Quarantine needs a cap, or it becomes the place tests go to die.

| Trigger | Response |
|---|---|
| Quarantine > 1% of tests | Flake work enters the sprint as scheduled work, not background |
| Quarantine > 2% of tests, or any expired entry | **Stop the line**: no new quarantine entries accepted until the count is back under the cap. New flakes must be fixed or the test deleted |
| Same test quarantined twice in 90 days | It does not go back to quarantine. It gets rewritten at a different layer or deleted |
| Quarantine count rising for 3 consecutive weeks | Escalate as a suite-health incident; the trend, not the level, is the signal |

## Rerun Ethics

| Context | Automatic retry acceptable? | Conditions |
|---|---|---|
| Unit tests on the merge gate | **No.** Ever | A unit test has no legitimate source of nondeterminism |
| Integration tests against local fakes | No | Same reasoning; the fake is in-process |
| E2E against real, shared infrastructure | Arguably, at 1 retry | Only with the pairings below |
| Post-merge / nightly suites | Yes, for triage value | Retry to *classify*, never to hide |
| Local developer runs | Irrelevant — do not build it in | Let developers rerun manually |

When retries are allowed, they are mandatorily paired with:

1. **A tracked defect per retried test**, opened automatically on first retry.
2. **A flake-rate metric that counts the retry**, so retries are visible as a number that can be driven down.
3. **A retry budget**: total retries per build is capped (e.g. 3). Exceeding the cap fails the build regardless of eventual green — otherwise a suite can be arbitrarily broken and still merge.
4. **A retry that reruns in isolation**, not in the original context, so the rerun result is diagnostic.

The failure mode of retries is not that they are wrong in principle; it is that `retries: 2` in a config file has no owner, no expiry, and no metric, so it never gets removed.

## Flake Budget

Set a suite-level target, publish it, and treat a breach the way you treat a broken build.

| Suite | Target | Breach response |
|---|---|---|
| Unit + integration (gate) | 0 known flakes; green rate ≥ 99% over trailing 100 runs | Stop-the-line: next commit is the fix |
| E2E gate | Green rate ≥ 95%; quarantine < 1% | Flake work takes priority over new E2E |
| Nightly/full | Green rate ≥ 90% | Weekly review; escalate on a 3-week negative trend |

Measure *suite green rate on trunk*, not per-test flake rate, as the headline number — it is what the team actually experiences, and per the arithmetic above, it is the number that goes non-linear.

Stop-the-line means what it says: the team's next unit of work is the flake, not the feature. This is the only policy that has ever been observed to work, because flake debt has no natural forcing function — nothing breaks in production when the suite is unreliable, it just quietly stops being a gate.

## Determinism By Construction

Prevention beats triage. Five design rules; each removes a whole cause from the table above.

| Rule | Enforcement |
|---|---|
| **No ambient time.** Time enters through an injected clock at one boundary | Lint/grep ban on `DateTime.utc_now`, `datetime.now`, `Date.now`, `time()` inside domain modules; allow in a single `Clock` adapter |
| **No ambient randomness.** All generators seeded, seed printed | Same treatment for `:rand`, `random`, `Math.random`, `uuid4` in domain code — take the value as an argument or from an injected generator |
| **No shared mutable state.** Every resource is per-test-owned and uniquely named | Randomized order in CI; a teardown assertion that global surfaces are clean |
| **No unbounded or fixed waits.** Every wait has a deadline and a predicate | Lint ban on `sleep` in test files; a single reviewed `eventually` helper is the sanctioned exception |
| **Explicit resource ownership.** Ports bound at 0, temp dirs unique, connections closed | Preflight that fails the run if a test hardcodes a port or writes outside its temp dir |

These are cheap on a new suite and expensive to retrofit, which is the argument for stating them in a test-strategy document before the first test is written.

> For where these rules live in a written strategy, see [test-strategy-and-architecture.md](test-strategy-and-architecture.md).
> For the setup/teardown structures that make per-test ownership natural, see [xunit-test-patterns.md](xunit-test-patterns.md).

### The one-line test for a proposed fix

After fixing a flake, ask: *what would have to change in the environment for this to flake again?* If the answer is "a slower runner," "a different timezone," "a different core count," or "a different order," it was mitigated, not fixed. A real fix makes the failure mode unreachable rather than unlikely.
