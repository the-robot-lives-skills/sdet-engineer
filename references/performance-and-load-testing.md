# Performance And Load Testing

This file covers designing and gating performance tests: the five load-profile shapes, deriving a
realistic workload from production telemetry, why percentiles (not averages) are the only honest
latency metric, coordinated omission, turning an SLO into a pass/fail assertion, and making
performance regression checks survive noisy CI. Read it when a load test is being designed from
scratch, when an existing one produces numbers nobody trusts, or when a CI gate on performance is
flaking.

## The Five Test Profiles

Each profile answers a different question and needs a different load curve. Conflating them — most
commonly running a "load test" and reporting it as a stress test's answer — produces a number that
answers nothing.

| Profile | Question it answers | Load curve shape | Typical duration |
|---|---|---|---|
| **Load** | Does the system meet its SLO at expected/forecast traffic? | Ramp to target throughput, hold flat | 10-30 min |
| **Stress** | Where does it break, and how does it fail? | Ramp past expected traffic until errors or SLO breach, keep climbing | 30-60 min |
| **Spike** | Does it survive a sudden surge, and recover after? | Flat baseline → step function to N× → back to baseline | Minutes for the spike, then a recovery-observation window |
| **Soak / endurance** | Do leaks or degradation show up only over time? | Flat, at or near expected load, sustained for hours | 4-24+ hours |
| **Capacity / scalability** | How does throughput scale with added resources? | Repeated load-test runs at increasing resource allocations (pods, cores, DB connections) | One load-test run per resource point |

Failure-mode differences that matter in practice:

- A **load test** that passes tells you the system meets today's SLO at today's traffic. It says
  nothing about the breaking point or about slow leaks.
- A **stress test** deliberately drives the system into failure to characterize *how* it fails —
  graceful shedding (503s, backpressure) versus catastrophic (OOM kill, cascading timeouts,
  connection-pool exhaustion taking down unrelated endpoints). The interesting artifact is the
  failure mode, not just the breaking throughput number.
- A **spike test** exercises autoscaling reaction time, cold-cache/cold-connection-pool penalties,
  and whether the system recovers cleanly or gets stuck in a degraded state (e.g., a connection
  pool that never refills, a circuit breaker that never closes again).
- A **soak test** is the only profile that catches memory growth, file-descriptor/connection leaks,
  log-file disk exhaustion, cache eviction pathologies, and certificate/token expiry mid-run. A
  30-minute load test cannot see any of these.
- A **capacity test** produces a scaling curve (throughput vs. cores/replicas/DB connections), used
  for sizing decisions — not a pass/fail gate. Where this feeds infrastructure sizing decisions,
  hand off to **principal-engineer** and **devops-engineer**; this file stops at producing the
  curve.

Run stress and soak profiles against dedicated environments, never against shared CI runners —
their entire point is to consume resources to exhaustion or over long wall-clock time.

## Workload Modeling

This is the step most teams skip, and skipping it is why most load tests are worthless: a
synthetic load shape that does not resemble production traffic measures a system that does not
exist.

Derive the model from telemetry, not from guessing:

| Dimension | Source | What it corrects for |
|---|---|---|
| **Endpoint distribution** | APM/access-log request counts by route, over a representative window (include a peak day) | Testing all endpoints equally when 80% of traffic hits three routes |
| **Think time** | Session traces — time between a user's requests | Closed-loop tests with zero think time overstate concurrency and understate real per-request cost under contention |
| **Session shape** | Funnel/journey analytics — sequence of endpoints per session, not independent random calls | Independent random requests miss cache warm/cold sequencing and cart/session state effects |
| **Payload size distribution** | Histogram of request/response body sizes from logs, not the median or a fixed fixture size | A fixed small payload hides large-payload behavior (serialization cost, GC pressure, network) |
| **Cache-hit ratio** | CDN/cache-layer metrics | An unrealistically cold or warm cache changes the bottleneck entirely (DB vs. edge) |
| **Data-set size** | Row/document counts, cardinality, and index selectivity in production (or a faithful clone) | A load test against 100 rows tells you nothing about 100M — index scans that are fine at small N become sequential scans or lock-contention hotspots at production scale |

The data-set size effect deserves its own emphasis: query plans, index effectiveness, cache hit
rates, and lock contention are all functions of data volume and cardinality, not just request rate.
A load test that passes against a freshly seeded, tiny database is not evidence the system holds up
in production — it is evidence the query planner behaves well on a toy dataset. Load-test against a
production-scale clone (masked/synthetic data preserving realistic cardinality) whenever the result
needs to be trusted as an absolute number rather than a relative regression check.

Build the mix as a weighted transaction list (endpoint, weight, think-time distribution, payload
sampler) once, and treat it as a first-class artifact reviewed alongside the SLO — a workload model
goes stale exactly as fast as the product does.

> For seeding representative test data at scale, see [fixture-management.md](fixture-management.md).

## Percentiles, Not Averages

**Averages hide the users who matter.** A p50 (median) latency of 80ms with a p99 of 4s is not "an
80ms service with occasional slowness" — it is a service where 1 in 100 requests waits 50× longer,
and at any real traffic volume that is thousands of miserable requests per hour. Report and gate on
**p50, p95, p99, and p99.9** together; never report a single mean or median as "the" latency.

Why the tail is where users live:

- **Tail latency amplification in fan-out architectures**: if a single user-facing request fans out
  to 20 backend calls and the response waits for all of them, the user-facing p50 approaches the
  *backend's p99* — because the probability that at least one of 20 calls lands in the slow tail
  rises fast. A backend p99 of 100ms becomes a user-facing p50 of roughly 100ms once fan-out is wide
  enough. This is why backend tail latency is a first-class SLI even when backend *average* latency
  looks fine.
- **p99.9 catches what p99 misses**: GC pauses, lock contention bursts, and cold-start effects often
  live in the 99.9th–99.99th percentile. At high request volumes (>10k req/s) that percentile still
  represents real, frequent user pain.

### Coordinated Omission

**What it is**: in a *closed-model* load generator, each virtual user issues a request, waits for
the response, then immediately issues the next one. If the system under test stalls (GC pause,
connection-pool exhaustion, a slow downstream), the generator's request rate *drops* during the
stall — it is "coordinated" with the SUT's slowness instead of independent of it. Requests that
*should* have been sent during the stall are simply never sent, so their (very bad) latency is never
recorded. The reported percentiles come out far better than what a real, independently-arriving
user population actually experienced.

**Why most load-testing tools understate latency because of it**: closed-loop, "N virtual users,
loop as fast as you can" is the default operating mode of many tools (naive JMeter thread groups,
naive Locust user loops, `ab`, plain `wrk`). During any SUT hiccup, exactly the requests that would
have shown the hiccup are the ones that never get sent.

**How to avoid it**: use **open-model** (constant-arrival-rate) load generation — the generator
issues requests at a fixed rate/schedule regardless of how long previous responses take, mirroring
independent real users who don't wait for one to finish before another starts. Concretely:

- `wrk2` (Gil Tene's coordinated-omission-corrected fork of `wrk`) fixes a target request rate and
  reports latency as if every scheduled request had been sent on time, even when the SUT stalls.
- `k6` in `constant-arrival-rate` (or `ramping-arrival-rate`) executor mode is open-model by design.
- Gatling's `constantUsersPerSec` / `atOnceUsers` injection profiles are open-model when not paired
  with a blocking pause-then-loop user script.
- Locust is closed-model by default (each simulated user loops task→wait→task); treat its
  concurrency numbers as approximate under SUT stress and prefer it for functional-shape load rather
  than tail-latency-sensitive benchmarking, or drive it with a fixed-rate custom `LoadTestShape`.

Rule of thumb: if a tool's concurrency knob is "number of virtual users," ask whether it's closed
(waits per user) or open (fixed arrival rate) before trusting a reported p99.

## Defining SLIs/SLOs For Tests

A load test without a stated threshold is a graph, not a test — it produces no pass/fail signal and
invites post-hoc rationalization ("that spike is probably fine").

1. **Pick the SLI**: usually a percentile latency (p95 or p99) per endpoint or endpoint class, plus
   an error rate (non-2xx/5xx ratio, or a domain-specific failure signal).
2. **Pick the SLO**: the threshold the SLI must clear, tied to a business or contractual reason
   ("checkout p99 < 800ms because cart abandonment measurably rises above that," not a round number
   picked for looking good).
3. **Encode it as an assertion the tool enforces**, not a chart a human eyeballs after the run:

```javascript
// k6 — thresholds fail the run (non-zero exit code) if breached
export const options = {
  scenarios: {
    checkout_load: {
      executor: 'constant-arrival-rate',
      rate: 50, timeUnit: '1s', duration: '15m',
      preAllocatedVUs: 100, maxVUs: 300,
    },
  },
  thresholds: {
    'http_req_duration{endpoint:checkout}': ['p(95)<800', 'p(99)<1500'],
    'http_req_failed{endpoint:checkout}': ['rate<0.001'],
  },
};
```

A threshold that trips fails the CI job (or the manual run) outright — no interpretation required.
Report the *distribution*, not just pass/fail, so a near-miss is visible before it becomes a miss.

> For turning failed thresholds into an actionable defect versus a flaky-gate problem, see
> [flaky-tests-and-determinism.md](flaky-tests-and-determinism.md).

## Performance Regression Gating In CI

Two different things get called "perf testing in CI," and conflating them wastes effort:

- **Microbenchmarks** — isolated, single-function timing (a hot loop, a serialization routine).
  Fast (milliseconds to seconds), runs every commit, but only tells you about the one code path
  benchmarked.
- **Full load tests** — exercise the whole service through the network stack. Expensive (minutes),
  environment-sensitive, but the only thing that catches integration-level regressions (an added
  N+1 query, a newly synchronous call in a hot path, a lock introduced across a service boundary).

**The core obstacle is run-to-run variance on shared CI runners.** Noisy-neighbor CPU steal,
inconsistent network conditions, and non-dedicated hardware mean a single wall-clock threshold
("must complete in under 200ms") will flake constantly — failing on a slow runner and passing on a
fast one regardless of the code change. Techniques that make wall-time gating usable, in order of
how much they actually fix the problem:

1. **Relative comparison against a baseline run in the same job** — run both the baseline (previous
   commit/main) and the candidate in the *same* CI job, back to back, on the *same* runner instance,
   and compare the ratio, not an absolute number. This cancels out most runner-to-runner variance
   because both runs share the noisy neighbor.
2. **Statistical significance rather than a single threshold** — take N repetitions of both baseline
   and candidate, and gate on a statistical test (e.g., a Mann-Whitney U test or a bootstrap
   confidence interval on the delta) rather than "candidate mean > baseline mean." Tools like
   Elixir's Benchee report this natively (`--parallel` runs plus stddev/percentiles per scenario);
   for ad hoc gating, a simple rule — reject only if the candidate's median exceeds the baseline's
   95th-percentile-of-repeated-baseline-runs — is far more stable than a bare mean comparison.
3. **Dedicated stable runners** — self-hosted, single-tenant runners (fixed CPU governor, no
   co-tenancy) for the subset of jobs that need wall-time numbers at all. Expensive to provision and
   maintain; reserve for the load tests that actually gate a release, not for every PR.
4. **The fallback: gate on a proxy metric instead of wall-time.** A deterministic count — SQL query
   count, allocation count, bytes transferred, syscall count — has *zero* run-to-run variance on
   identical code, so it needs no statistics and no baseline-comparison scaffolding: it either
   changed or it didn't.

**Emphasize the deterministic-proxy approach.** An N+1-query regression test is far more valuable
per unit of engineering effort than a flaky wall-time gate: it is exact, it never flakes, it runs in
milliseconds, and it catches the single most common cause of production latency regressions before
merge.

```elixir
# ExUnit + Ecto — deterministic query-count assertion, no timing involved
test "listing orders with items does not N+1" do
  insert_list(20, :order, with_items: 3)

  {queries, _result} = count_queries(fn ->
    Orders.list_with_items()
  end)

  assert queries <= 3  # 1 for orders, 1 preload for items, 1 headroom — not 21
end
```

```javascript
// Playwright/API test — deterministic byte-transfer proxy, no timing involved
test('product list payload does not balloon', async ({ page }) => {
  const sizes = [];
  page.on('response', (r) => r.url().includes('/api/products') && sizes.push(r.headers()['content-length']));
  await page.goto('/products');
  expect(Number(sizes[0])).toBeLessThan(50_000); // catches an accidentally unpaginated field
});
```

> For CI job structuring, sharding, and where perf gates sit in the pipeline, see
> [ci-test-orchestration.md](ci-test-orchestration.md); for the general noisy-shared-infra flake
> class, see [flaky-tests-and-determinism.md](flaky-tests-and-determinism.md).

## Benchmark Hygiene

Rules that apply to any microbenchmark, regardless of language:

- **Warm up before measuring.** JIT compilers (V8, JVM) and the BEAM's own hot-path optimizations
  need iterations before they reach steady state; the first N calls measure compilation, not the
  code. BEAM-specific: process/ETS table warm-up and NIF loading also skew a cold first call.
  Benchee runs a configurable `warmup` phase before the measured phase by default — do not set it to
  zero.
- **Isolate GC interference**, or measure it deliberately. A benchmark that straddles a GC pause
  reports an outlier that has nothing to do with the code; report percentiles across many iterations
  so one paused iteration doesn't dominate a mean, and if GC behavior itself is the subject, measure
  GC pause time and frequency explicitly rather than inferring it from wall-clock noise.
- **Measure the right thing.** Benchmarking `parse_and_validate(input)` when the regression is only
  in `validate` hides the signal in noise from `parse`; isolate the changed unit.
- **Guard against dead-code elimination.** An optimizing compiler can discard a benchmark body
  entirely if its result is never observed. Consume the result (return it, sum it into an
  accumulator, `black_box`/`Bench.black_box`-equivalent it) so the compiler cannot prove the
  computation is unobservable. Google Benchmark provides `benchmark::DoNotOptimize`; C/C++
  benchmarks without this guard are close to meaningless.
- **Report variance alongside the mean** — stddev, min/max, or a percentile spread. A mean with no
  variance reported cannot be compared meaningfully to another run; "12ms ± 0.3ms" and "12ms ± 8ms"
  are very different claims even with an identical mean.

## Profiling To Explain Results

**A load test tells you *that* something is slow; a profiler tells you *why*.** Never optimize from
a load test's aggregate numbers alone — they identify a symptom (this endpoint's p99 regressed) but
carry no information about which function, query, or allocation is the cause. After a load or
stress test surfaces a regression:

1. Reproduce the slow path in isolation (or under a lighter, profiler-attachable load).
2. Attach a profiler at the appropriate layer: flame graphs (`perf` + FlameGraph, `pprof` for Go,
   `:eprof`/`:fprof`/`observer_cli` for BEAM, Chrome DevTools/`clinic.js` for Node, `py-spy`/`cProfile`
   for Python, `perf`/Valgrind's callgrind for C/C++).
3. Read the profile to find the actual hot path — often not where intuition points (a
   serialization step, a redundant re-render, a lock held longer than expected).
4. Fix the specific cause, then re-run the *same* load test to confirm the aggregate number moved.

This handoff — load test locates the symptom, profiler locates the cause, code change targets the
cause, load test confirms the fix — is the whole loop. Skipping the profiling step and guessing at
optimizations from a graph alone is a common and expensive failure mode. Production-level profiling
methodology and hardware-level latency reasoning belong to **principal-engineer**; this file's scope
ends at "attach a profiler to explain a test result."

## Resource Assertions

A soak test's value is almost entirely in resource-trend assertions, not in the latency numbers
(which should just stay flat if nothing leaks). Assert on trends, not single readings:

| Resource | Signature of a leak | Concrete assertion shape |
|---|---|---|
| **Memory growth** | RSS/heap climbs monotonically over the soak, doesn't plateau | Sample every N minutes; assert the linear-regression slope of RSS vs. time is within X MB/hour, not just "under Y MB at the end" |
| **File descriptors** | `lsof \| wc -l` (or `/proc/<pid>/fd` count) rises without bound | Sample FD count at start and end; assert `end - start < small_constant` per fixed request count |
| **DB/HTTP connection leaks** | Pool's active-connection count trends up even at steady request rate | Assert pool checked-out count returns to baseline within one idle interval after load stops |
| **Goroutine / process / Task leaks** | `runtime.NumGoroutine()`, BEAM process count (`:erlang.system_info(:process_count)`), or Task/thread count grows unbounded | Snapshot count before and after a fixed number of operations; assert delta is bounded (accounting for legitimate pool warm-up) |
| **Connection-pool saturation** | Request queue time against the pool rises even though raw handler latency is flat | Track "time waiting for a pool connection" as its own metric, separate from total request latency, and assert it stays near zero under target load |

The pattern in every row: measure a trend or a before/after delta over the sustained run, not a
single point-in-time value — a single reading cannot distinguish "leaking" from "large but stable."

## Test Environment Fidelity

What breaks when the test runs against a scaled-down environment (fewer replicas, a small DB
instance, a shared/noisy cluster) versus production-shaped infrastructure:

**Transfers from a scaled-down environment:**
- Relative regressions — "this change made checkout 30% slower than the previous commit," measured
  back-to-back on the same environment, is valid evidence even if the environment is small.
- The *existence* of a resource leak in a soak test — a leak that grows unbounded will show up on
  small hardware too, just faster (less headroom to absorb it).
- Correctness of the load-generation logic itself (workload mix, threshold wiring).

**Does not transfer:**
- Absolute capacity numbers — "this service handles 5,000 req/s" measured on a 2-core staging pod
  says nothing about the 16-core production node's actual ceiling; scaling is rarely linear across
  that gap (cache sizes, connection pool limits, NUMA effects, and network path all differ).
- Absolute latency numbers when the datastore is a different tier/size than production, or the
  data-set is far smaller (see the data-set-size effect in Workload Modeling above) — a query that's
  fast on a toy dataset can be a full table scan at production cardinality.
- Failure-mode characterization from a stress test — a small environment may exhaust a *different*
  resource first (e.g., runs out of memory before production would ever hit its actual bottleneck,
  which might be connection-pool size or a downstream rate limit).

Label every reported number with which category it falls in, and never let an absolute number from
a scaled-down environment quietly become a capacity claim in a planning document.

## Tooling

| Tool | Model | Best fit |
|---|---|---|
| **k6** | Open (constant/ramping-arrival-rate executors); also supports closed VU-loop executors | Scriptable JS load tests, CI-native (thresholds fail the run), good default for HTTP/gRPC/WebSocket load and smoke tests |
| **Gatling** | Open with `constantUsersPerSec`/injection profiles; can be closed if scripted as a blocking loop | High-throughput JVM-based load, rich HTML reports, Scala/Java DSL, strong for complex multi-step scenarios |
| **Locust** | Closed by default (task loop per simulated user); can be made open with a custom `LoadTestShape` | Python-native scripting, good for teams already in Python, best for functional-shape/ramp testing rather than tail-latency-critical benchmarking |
| **JMeter** | Closed by default (thread-group loop); plugins exist for arrival-rate/open-model shaping | Legacy/enterprise ecosystems, protocol breadth (JDBC, JMS, SOAP) beyond plain HTTP, GUI-first workflow |
| **wrk / wrk2** | wrk: closed. wrk2: open, coordinated-omission-corrected | Raw HTTP throughput/latency micro-load from the command line; wrk2 specifically when tail-latency accuracy under load matters |
| **Vegeta** | Open (fixed-rate attack) | Simple, scriptable, fixed constant-rate HTTP load from Go, good for quick open-model smoke checks and library/CI integration |
| **Benchee** (Elixir) | N/A — microbenchmark, not a load generator | In-process function-level benchmarking with warmup, percentiles, and memory measurement built in |
| **Beamchmark** (Elixir) | N/A — system-level BEAM benchmark | Measuring BEAM scheduler/reduction/GC behavior under a workload, not just wall-clock |
| **tinybench** (JS/TS) | N/A — microbenchmark | In-process function benchmarking for Node/browser code, Vitest-integrable |
| **autocannon** (JS/TS) | Closed-loop by default (connection pool reissues immediately) | Quick local HTTP load smoke tests for Node services |
| **pytest-benchmark** (Python) | N/A — microbenchmark | Function-level benchmarking integrated into an existing pytest suite, with regression comparison via `--benchmark-compare` |
| **Locust** (Python, load) | see above | — |
| **Google Benchmark** (C/C++) | N/A — microbenchmark | Rigorous C++ microbenchmarking with `DoNotOptimize`/`ClobberMemory`, statistical reporting, widely used as the reference tool for this stack |

## Worked Example: Adding A Regression Gate To A Service

A hypothetical `orders` service gets two gates added to its CI pipeline: one deterministic and fast
(every PR), one a full load smoke test (nightly and pre-release).

**1. Deterministic query-count regression test** — catches the most common real-world regression
(an added N+1) with zero flake risk, runs in the normal test suite on every PR:

```elixir
test "GET /orders/:id/items issues a bounded number of queries" do
  order = insert(:order, items: build_list(5, :order_item))

  {query_count, conn} = count_queries(fn ->
    get(build_conn(), ~p"/api/orders/#{order.id}/items")
  end)

  assert conn.status == 200
  assert query_count <= 2  # order lookup + one preload; a per-item query would fail this
end
```

Rationale for the threshold: the endpoint's own code issues exactly 2 queries when written
correctly (fetch order, batch-load items); any regression that reintroduces a per-item query pushes
this to 6, failing immediately and pointing straight at the diff that caused it.

**2. k6 smoke-load job** — a light, short open-model run against a staging deploy, gated on p95/p99
and error rate, run nightly (not per-PR, because it needs a live deployed environment):

```javascript
export const options = {
  scenarios: {
    orders_smoke: {
      executor: 'constant-arrival-rate',
      rate: 20, timeUnit: '1s', duration: '5m',
      preAllocatedVUs: 50, maxVUs: 150,
    },
  },
  thresholds: {
    'http_req_duration{endpoint:orders_list}': ['p(95)<400', 'p(99)<900'],
    'http_req_failed': ['rate<0.005'],
  },
};

export default function () {
  const res = http.get(`${__ENV.BASE_URL}/api/orders?limit=20`);
  check(res, { 'status is 200': (r) => r.status === 200 });
}
```

Rationale: 20 req/s is well below expected peak (a *load*-profile smoke check, not a stress test) —
its job is to catch a gross regression (a missing index, a newly synchronous call) before release,
not to find the breaking point. `constant-arrival-rate` is chosen specifically so a slow response
doesn't self-throttle the generator and mask the very regression the gate exists to catch
(coordinated omission). The thresholds are the service's actual on-call-agreed SLO for this
endpoint, not a round number — a failure here is a real, actionable regression, not noise.

> For test-double or integration-test strategy on the same endpoints, see
> [contract-and-integration-testing.md](contract-and-integration-testing.md).
