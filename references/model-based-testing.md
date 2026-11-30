# Model-Based Testing

Model-based testing (MBT) builds an abstract model of intended behavior, generates test sequences by traversing that model, and compares the system's responses to the model's. Read this file when the bug surface is *sequences of operations* rather than single calls — protocol implementations, lifecycle state machines, caches, connection pools, permission systems — or when you have a legal/illegal transition table that example tests are sampling by hand and badly. The practical entry point for most teams is stateful property testing, which is MBT with a hand-written reference implementation instead of a formal model; that section has runnable code in three stacks.

> For single-call laws over a large input domain (round-trip, invariants, metamorphic), see [property-based-testing.md](property-based-testing.md).
> For reducing a finite parameter matrix rather than exploring a state graph, see [combinatorial-testing-oats.md](combinatorial-testing-oats.md).
> For coverage-guided byte-level input search, see [fuzz-testing.md](fuzz-testing.md).
> For the cross-service agreement layer MBT does not replace, see [contract-and-integration-testing.md](contract-and-integration-testing.md).

## What MBT Is, and What It Is Not

| | Example test | Property test | Model-based test |
|---|---|---|---|
| Oracle | A literal you wrote | A law | A **model** that computes expected behavior |
| Input | One case | A distribution over one call | A generated *sequence* of calls |
| Finds | Regressions you anticipated | Violated laws | Illegal orderings, stale state, missed transitions |
| Fails with | A named case | A shrunk value | A shrunk **command sequence** |
| Main risk | Sampling by hand | Tautological property | **Abstraction gap** — model wrong the same way as code |

MBT and stateful PBT are the same technique at different formality. The distinguishing feature is the model: an artifact separate from the implementation that says what *should* happen. Everything else — generation, execution, shrinking — is machinery.

## Building the Model

Three forms, in increasing cost:

### 1. Finite state machine (FSM)

States and labelled transitions, no data. Adequate when the interesting behavior is "which operations are legal now."

```
Order lifecycle:
  draft --submit--> pending --authorize--> paid --ship--> shipped --deliver--> delivered
    |                  |                    |               |
    +---cancel---> cancelled <--cancel------+               +--return--> returned

Illegal (must be rejected): ship(paid→shipped) before authorize; cancel(shipped);
                            authorize(delivered); submit(pending)
```
The *illegal* transitions are the payload. An FSM's value is that it enumerates them, so the generator can attempt each one and assert rejection — which nobody does by hand past the obvious cases.

### 2. Extended FSM (EFSM)

State plus variables plus guards. Needed as soon as legality depends on data: `refund` is legal in `paid` **only if** `refunded_total + amount <= captured_total`.

```
state: paid
guard: refunded + amt <= captured
action: refund(amt)
effect: refunded' = refunded + amt;  next_state = (refunded' == captured) ? refunded : paid
```
EFSMs are where hand-drawn diagrams stop being enough and a model in code starts paying.

### 3. Simplified reference implementation — what most teams should build

A small, obviously-correct, in-memory implementation of the same interface. No persistence, no concurrency, no performance, no error recovery: a dict, a list, a counter.

| SUT | Model |
|---|---|
| LRU cache with TTL and sharding | `OrderedDict` + a fake clock; evict on size only when TTL is not the property under test |
| Connection pool | `int` of checked-out count + a `set` of live handles |
| Rate limiter (token bucket) | `float` tokens + fake clock, refill computed on read |
| Permission engine with inheritance | `dict[(subject, object)] -> set[action]`, flattened eagerly |
| Ledger service | `dict[account] -> Decimal` |

**When a full formal model is worth it:** the behavior is a published protocol with a specification document (TCP, MQTT, OAuth token lifecycle, a Raft implementation), safety properties are load-bearing (money, medical, avionics), or the same model will be reused to test multiple implementations (client and server, three language SDKs). Otherwise the reference implementation is enough, and it is the version teams actually maintain.

**Modeling rules that keep it maintainable:**

- The model must be **written from the specification**, not read off the implementation. If you translate the code into a model, you have built an expensive tautology.
- The model has **no error handling** other than what the spec mandates; it may `raise` on precondition violations, because preconditions gate generation.
- The model is **allowed to be slow** — it runs on tiny inputs only.
- The model lives in the test tree and is reviewed as production code.

## Coverage Criteria Over Models

Same discipline as code coverage, applied to the graph. Know which criterion your generated suite satisfies.

| Criterion | Requirement | Strength | Typical cost |
|---|---|---|---|
| **State coverage** | Every state visited at least once | Weakest useful | ~#states sequences |
| **Transition coverage** | Every edge traversed at least once | The practical default | 1 walk if the graph is Eulerian-ish; else a few |
| **Transition-pair (2-switch)** | Every legal pair of consecutive edges traversed | Catches "action A then B" bugs | Grows with branching factor squared |
| **Path coverage (bounded k)** | Every path of length ≤ k | Strong, explodes fast | Exponential in k |
| **All-illegal-transitions** | Every *absent* edge attempted and rejected | Orthogonal; often the highest-yield | #states × #actions − #edges |

That last row is not in the classical literature's core list, and it is the one most suites omit entirely. In the order FSM above, transition coverage needs 8 sequences; illegal-transition coverage needs roughly 6 states × 6 actions − 8 legal = ~28 rejection checks. The production incidents come from the 28.

### Worked criterion comparison

For the order FSM:

```
State coverage (1 walk):
  submit, authorize, ship, deliver                       # visits draft..delivered, misses cancelled/returned
  + submit, cancel                                       # cancelled
  + submit, authorize, ship, deliver, return             # returned

Transition coverage (adds the edges the walks above missed):
  + submit, authorize, cancel                            # paid --cancel--> cancelled
  + submit, cancel                                       # pending --cancel--> cancelled  (already covered)

Transition-pair coverage (examples of newly required pairs):
  (submit, authorize), (authorize, ship), (ship, deliver), (deliver, return),
  (submit, cancel), (authorize, cancel), ...             # each consecutive legal pair once
```

### Chinese Postman

To cover every transition in a minimal walk, treat the FSM as a directed graph and solve the **Chinese Postman Problem** (Kwan, 1962): find the shortest closed walk traversing every edge at least once. If the graph is Eulerian (every vertex has equal in- and out-degree, and is connected), the walk length equals the edge count — optimal. Otherwise you duplicate a minimum-cost set of edges to balance degrees, then take an Euler circuit.

Practical value: it turns "cover all 34 transitions" from 34 separate tests with 34 setups into **one long test** with 34 assertions and one setup. That is a large runtime win on E2E-priced steps. Practical cost: one long test has a worse failure signal — a break at step 19 aborts steps 20–34. Rule of thumb: use a postman walk for cheap in-process models; use per-transition tests when each step costs a browser round trip and you want independent failures.

> For the tradeoff between long walks and independent tests at the UI layer, see [ui/index.md](ui/index.md).

## Test Generation Strategies

| Strategy | How | Best for | Weakness |
|---|---|---|---|
| **Random walk** | Uniformly pick a legal action each step | Cheap exploration; the default in stateful PBT | Sticks in dense regions; rare transitions may never fire |
| **Weighted random** | Bias toward under-exercised or high-risk actions | Same, with better tail coverage | Requires tracking coverage during generation |
| **Guided / greedy** | At each step pick the action leading toward the nearest uncovered transition | Reaching transition coverage fast | Needs the full graph up front; poor for EFSMs with data guards |
| **Shortest path to target** | BFS/Dijkstra from initial state to a target state, then run the interesting action | Reproducing a specific scenario, setup for a targeted assertion | Only tests the one target |
| **Bounded exhaustive** | Enumerate all sequences of length ≤ k | Small protocols, high assurance | Exponential; k=4 over 6 actions is already 1,555 sequences |
| **Chinese Postman** | Minimal edge-covering closed walk | Minimal runtime for transition coverage | Single long test, poor isolation |

In practice: **random walk plus a guided pass**. Random finds the surprising sequences; the guided pass guarantees the coverage criterion you committed to. Report achieved transition coverage as a metric alongside line coverage — it is a far better adequacy signal for stateful code.

> For where these sit on the adequacy ladder, see [coverage-and-adequacy.md](coverage-and-adequacy.md).

## The Abstraction Gap

The central risk, and the one that makes MBT oversold. **A passing MBT run proves conformance to the model, not correctness.** Everything the model abstracts away is untested by this technique — by design, and you must be explicit about what that is.

| Belongs in the model | Deliberately does not |
|---|---|
| Legal/illegal operation ordering | Serialization format, wire encoding |
| State-dependent return values | Latency, throughput, resource usage |
| Data invariants (balances, counts, key sets) | Persistence durability, crash recovery |
| Error *classification* (rejected vs accepted) | Error message text |
| Guard conditions on transitions | Concurrency interleavings, unless the model is concurrent |
| Idempotence/retry semantics | Logging, metrics, tracing |

Write this table down for your model, in the test file. A reviewer's first question should be answerable: "what does this suite not check?"

### The shared-wrong-assumption failure

The most damaging MBT failure mode: the same engineer writes the implementation and the model on the same afternoon, from the same mental picture. Both believe `cancel` is legal in `shipped`. The suite is green forever and the model has certified the bug.

Countermeasures, in order of effectiveness:

1. **Write the model from the specification document, not the code**, and cite spec section numbers in comments. If there is no spec, MBT is producing one — get it reviewed by someone who did not write the implementation.
2. **Different author.** Model by the person who wrote the requirements; implementation by someone else.
3. **Model first**, before or alongside the implementation, and review it as a design artifact.
4. **Mutation-test the model relationship.** Inject defects into the *implementation* and confirm the MBT suite kills them. A surviving mutant in an operation the model covers means the model shares the defect or the postconditions are too weak. This is the only mechanical check that catches shared assumptions.

> For running that mutation check, see [defect-seeding-and-mutation-testing.md](defect-seeding-and-mutation-testing.md).

A second, milder gap: models drift. When the spec changes, the model must change in the same commit as the implementation, or the suite starts failing for the "wrong" reason and gets weakened to make it pass. Treat a model edit in a PR as a specification change requiring the same review bar.

## Online vs Offline MBT

| | Offline (generate, then run) | Online (drive live from the model) |
|---|---|---|
| Test suite | Materialized as concrete sequences, checked into the repo | Generated at run time, never stored |
| Reproducibility | Exact; the sequence is a file | Only via seed, and only if the SUT is deterministic |
| Reviewability | High — a human can read the generated cases in the PR | None |
| Exploration | Fixed at generation time | Unbounded; finds new sequences every run |
| Adaptivity | Cannot react to the SUT's actual response | Can branch on observed output (essential when the model is nondeterministic) |
| CI fit | Good | Poor — new failures appear on unrelated PRs |

**Recommendation:** offline with pinned seeds in CI; online exploration nightly.

Concretely: generate the transition-coverage suite once, commit it, and run it as ordinary tests — deterministic, fast, reviewable, and a diff shows exactly which sequences changed when the model changed. Separately, run a nightly online random walk at 10–100× the sequence length; when it finds a violation, **pin the shrunk sequence into the offline suite** in the same commit as the fix. The offline suite is the regression guard; the nightly job is the discovery mechanism.

The failure mode to avoid is online generation on the PR-blocking path. A developer changing an unrelated module gets a red build from a sequence nobody has seen, cannot reproduce it locally, and learns to rerun until green — which is how a team acquires a permanent flake culture.

> For rerun policy and why "retry until green" is banned, see [flaky-tests-and-determinism.md](flaky-tests-and-determinism.md).

## Stateful Property Testing as Practical MBT

Start here. The shape is identical in every framework:

```
command      := an operation on the SUT, with generated arguments
precondition := is this command legal given the current MODEL state?
run          := execute against the SUT, capture the result
next         := advance the MODEL state
postcondition:= does the SUT result agree with the MODEL?
invariant    := does a global property hold after every step?
```

Shrinking removes commands from the sequence and then shrinks each command's arguments — which is why a 60-step failure becomes a 3-step reproduction.

### Python — Hypothesis `RuleBasedStateMachine`

The most ergonomic of the three. `@rule` declares a command, `@precondition` guards it, `@invariant` runs after every step, and `Bundle` threads returned handles between commands.

```python
from hypothesis import strategies as st
from hypothesis.stateful import RuleBasedStateMachine, rule, precondition, invariant, Bundle

class LRUCacheMachine(RuleBasedStateMachine):
    keys = Bundle("keys")

    def __init__(self):
        super().__init__()
        self.sut = LRUCache(capacity=4)
        self.model = {}            # dict is the model; insertion order = recency

    @rule(target=keys, k=st.text(min_size=1, max_size=3), v=st.integers())
    def put(self, k, v):
        self.sut.put(k, v)
        self.model.pop(k, None)
        self.model[k] = v
        while len(self.model) > 4:
            self.model.pop(next(iter(self.model)))     # evict least-recently-used
        return k

    @rule(k=keys)
    def get(self, k):
        got = self.sut.get(k)
        assert got == self.model.get(k), f"get({k!r}): sut={got} model={self.model.get(k)}"
        if k in self.model:                            # a hit refreshes recency
            self.model[k] = self.model.pop(k)

    @precondition(lambda self: len(self.model) > 0)
    @rule()
    def evict_oldest(self):
        self.sut.evict_oldest()
        self.model.pop(next(iter(self.model)))

    @invariant()
    def size_and_keys_agree(self):
        assert self.sut.size() == len(self.model)
        assert set(self.sut.keys()) == set(self.model)

TestLRUCache = LRUCacheMachine.TestCase
```

Notes: `TestCase` at module scope is what pytest collects. The `@invariant` catches the class of bug where `get` returns the right value but the internal recency list has diverged — invisible to postconditions alone, and the reason invariants are worth writing.

> For pytest collection and fixture interaction with stateful machines, see [stacks/python-pytest.md](stacks/python-pytest.md).

### JS / TS — fast-check model-based runner

`fc.commands` generates the sequence; `fc.modelRun` executes it against a `{ model, real }` pair. Each command implements `check(model)` (precondition) and `run(model, real)` (execute + advance + assert).

```typescript
import fc from "fast-check";

type Model = { checkedOut: number; capacity: number };

class Acquire implements fc.Command<Model, Pool> {
  check = (m: Model) => m.checkedOut < m.capacity;
  run(m: Model, p: Pool) {
    const conn = p.acquire();
    expect(conn).not.toBeNull();
    m.checkedOut += 1;
    expect(p.inUse()).toBe(m.checkedOut);
  }
  toString = () => "acquire()";
}

class Release implements fc.Command<Model, Pool> {
  check = (m: Model) => m.checkedOut > 0;
  run(m: Model, p: Pool) { p.release(); m.checkedOut -= 1; expect(p.inUse()).toBe(m.checkedOut); }
  toString = () => "release()";
}

class AcquireWhenFull implements fc.Command<Model, Pool> {
  check = (m: Model) => m.checkedOut === m.capacity;          // illegal-transition probe
  run(_m: Model, p: Pool) { expect(() => p.acquire()).toThrow(PoolExhausted); }
  toString = () => "acquire() [expect exhausted]";
}

test("pool never over-issues", () => {
  fc.assert(fc.property(
    fc.commands([fc.constant(new Acquire()), fc.constant(new Release()),
                 fc.constant(new AcquireWhenFull())], { maxCommands: 50 }),
    (cmds) => fc.modelRun(() => ({ model: { checkedOut: 0, capacity: 3 }, real: new Pool(3) }), cmds),
  ), { numRuns: 200 });
});
```
`toString` matters: it is what the shrunk counterexample prints. Without it the report is unreadable. `AcquireWhenFull` is the illegal-transition criterion expressed as a command — the pattern generalizes.

> For Jest/Vitest wiring, see [stacks/js-ts.md](stacks/js-ts.md).

### Elixir — PropEr `proper_statem`, or StreamData by hand

PropEr provides `proper_statem` (`command/1`, `precondition/2`, `postcondition/3`, `next_state/3`) — the closest thing on the BEAM to a full statem framework, and `proper_fsm` for explicit state labels.

```erlang
%% PropEr statem callbacks (Erlang syntax; callable from Elixir via :proper_statem)
initial_state() -> #{tokens => 5, cap => 5}.

command(#{tokens := _}) ->
  proper_types:oneof([{call, limiter, take, [proper_types:integer(1, 3)]},
                      {call, limiter, refill, []}]).

precondition(#{tokens := T}, {call, limiter, take, [N]}) -> N =< T;
precondition(_, _) -> true.

next_state(S = #{tokens := T}, _R, {call, limiter, take, [N]})  -> S#{tokens := T - N};
next_state(S = #{tokens := _, cap := C}, _R, {call, limiter, refill, []}) -> S#{tokens := C}.

postcondition(#{tokens := T}, {call, limiter, take, [N]}, Result) -> Result =:= {ok, T - N};
postcondition(_, _, _) -> true.
```

If you would rather stay in Elixir and avoid PropEr's Erlang-flavored API, StreamData has no statem module — build the loop yourself. It is ~30 lines and shrinks acceptably because the command list is a generated list:

```elixir
property "rate limiter never issues more than capacity" do
  check all cmds <- list_of(one_of([
              tuple({constant(:take), integer(1..3)}), constant({:refill, nil})
            ]), max_length: 40) do
    {:ok, pid} = Limiter.start_link(cap: 5)
    Enum.reduce(cmds, %{tokens: 5, cap: 5}, fn
      {:take, n}, %{tokens: t} = m when n <= t ->
        assert {:ok, remaining} = Limiter.take(pid, n)
        assert remaining == t - n
        %{m | tokens: t - n}
      {:take, n}, %{tokens: t} = m ->
        assert {:error, :exhausted} = Limiter.take(pid, n)   # illegal transition rejected
        assert t < n
        m
      {:refill, _}, %{cap: c} = m -> :ok = Limiter.refill(pid); %{m | tokens: c}
    end)
  end
end
```
The hand-rolled version's weakness is shrinking quality: removing a command from the middle can invalidate later preconditions, so the shrunk sequence may take a different branch. Handling both branches inside the reduce (as above) is what keeps it valid — the same lesson as shrink-safe generators.

> For shrink-safety and generator construction, see [property-based-testing.md](property-based-testing.md).
> For ExUnit and PropEr setup, see [stacks/elixir-exunit.md](stacks/elixir-exunit.md).

## Where MBT Pays Off

| Domain | Bug surface | Model shape |
|---|---|---|
| **Protocol implementations** | Message ordering, retransmit, handshake states | FSM from the RFC |
| **Lifecycle state machines** | Illegal transitions reachable only via a long path | FSM/EFSM with a legality table |
| **Caches & invalidation** | Stale reads after a specific write/evict interleaving | dict + recency list |
| **Connection/resource pools** | Leaks, double-release, over-issue under churn | counter + handle set |
| **Permission / RBAC systems** | Grant-revoke-inherit sequences leaving residual access | flattened `(subject, object) -> actions` |
| **Idempotency & retry layers** | Replay of a request after partial failure | seen-key set + stored response |
| **Undo/redo, editors, CRDTs** | Divergence after a specific op interleaving | reference document |

### A bug class only MBT finds

Order service, five steps, all individually legal:

```
1. submit(order)          draft   -> pending
2. authorize(order)       pending -> paid          (captures $100)
3. refund(order, 100)     paid    -> refunded      (refunded_total = 100)
4. ship(order)            ...     -> shipped       <-- BUG: guard checks `captured > 0`, not state
5. cancel(order)          shipped -> cancelled     (issues a second refund of $100)
```

Every hand-written test in the suite covers a single transition, and each of these transitions passes in isolation. Step 4's guard was written as "has money been captured" rather than "is the order in `paid`" — a distinction invisible until a refund happens *before* shipment. Nobody writes that five-step test by hand because nobody imagines refunding before shipping.

A random walk over the EFSM hits it within a few hundred sequences; shrinking reduces it to exactly the five commands above. The postcondition that catches it is not on `ship` — it is the invariant `total_refunded <= total_captured`, checked after every command. **Global invariants catch what per-command postconditions miss**, and they are cheap; write them first.

## Where MBT Does Not Pay

| Situation | Why | Instead |
|---|---|---|
| Stateless transforms | No sequence, no state, no model worth writing | Property tests ([property-based-testing.md](property-based-testing.md)) |
| UI layout and visual output | The model would have to encode rendering | [ui/visual-regression-testing.md](ui/visual-regression-testing.md) |
| CRUD over a single table | Model is the database; you would test the ORM | Example + contract tests |
| Behavior that is a lookup table | The table is already the model; traverse it directly with parameterized tests | [combinatorial-testing-oats.md](combinatorial-testing-oats.md) |
| Model would cost more than the defects it finds | Common below ~6 states with no data guards | Enumerate transitions as example tests |
| Nondeterministic SUT with no observable ordering | Postconditions cannot be written; failures are unreproducible | Fix observability first, then revisit |

Rough threshold: MBT earns its keep above roughly **6 states or 3 state variables with guards**, or when the same model can test more than one implementation. Below that, an explicit transition table driving parameterized tests is cheaper and just as thorough.

## Tooling Landscape

Named honestly, and split by what each actually does. Confusing a design verifier for a test generator is a common and expensive mistake.

### Test generators (produce or drive executable tests)

| Tool | Stack | Model form | Notes |
|---|---|---|---|
| **Hypothesis stateful** (`RuleBasedStateMachine`) | Python | Reference impl in Python | Best ergonomics; integrated shrinking; `@invariant` support |
| **fast-check** `fc.commands` / `fc.modelRun` | JS/TS | Command classes + model object | Sync and async variants; `toString` drives report quality |
| **PropEr** `proper_statem` / `proper_fsm` | Erlang/Elixir | Callback module | The BEAM standard; parallel statem available for race detection |
| **QuickCheck (Quviq)** `eqc_statem` | Erlang | Callback module | Commercial; the original; parallel/cluster testing is its strength |
| **GraphWalker** | JVM, model files | Explicit FSM graph (GraphML/JSON) | True offline generator with selectable coverage criteria and stop conditions |
| **Modbat** | Scala/JVM | Extended FSM DSL | Research-grade; good for protocol/API models |
| **stateful_check** | Clojure | Command maps | test.check-based |

### Design verifiers (check a *design*, do not generate tests)

| Tool | What it does | What it does **not** do |
|---|---|---|
| **TLA+ / TLC** | Model-checks a specification for safety/liveness violations over all reachable states | Produce tests for your implementation; verify your code |
| **Alloy** | Bounded relational model finding over a structural spec | Execute against a running system |
| **P** | State-machine language with model checking, used for distributed protocol design | Replace an implementation test suite |

The productive relationship: use TLA+ or Alloy to find design errors *before* implementation, then use the same state machine as the source for a stateful-PBT model that tests the implementation. TLA+ finding a counterexample trace and that trace being pinned as an executable test is the strongest workflow available, and it is also rare — treat it as a tool for the two or three genuinely hard protocols in a system, not a general practice.

## Adoption Checklist

1. Pick the stateful component with the worst incident history — cache, pool, lifecycle, permissions.
2. Write the legality table: states × actions, marking legal/illegal. This alone often finds bugs.
3. Write the reference model **from the spec**, ideally not by the implementation's author.
4. Write the global invariants before the per-command postconditions; they catch more.
5. Add illegal-transition commands that assert rejection — not just the legal path.
6. Start with random-walk stateful PBT, ~200 runs, 30–50 commands per sequence, in CI.
7. Generate an offline transition-coverage suite and commit it; report transition coverage as a metric.
8. Run a nightly online walk at 10–100× length; pin every shrunk counterexample into the offline suite.
9. Mutation-test the implementation against the MBT suite to detect a model that shares the code's assumptions.
10. Document, in the test file, what the model deliberately abstracts away.
