# Elixir And ExUnit

How the general principles in this skill land in Elixir: ExUnit mechanics worth knowing precisely, the OTP testing problem and its deterministic solutions, Mox as a design forcing-function, the Ecto SQL Sandbox and its async-safety rules, and the Phoenix/LiveView testing layers. Read this before writing or auditing any `.exs` test in an Elixir project, and especially before reaching for `Process.sleep`.

> For Elixir and OTP depth beyond testing, see **elixir-engineer**.

## ExUnit Fundamentals

### `async: true` and what makes a test unsafe for it

`use ExUnit.Case, async: true` lets a module run concurrently with *other async modules*; tests
within a module are always serial. It is a correctness decision, not a performance knob.

| Unsafe for `async: true` | Why | Fix |
|---|---|---|
| Named process (`name: __MODULE__`, global Registry key) | Two modules fight for the name; `start_supervised!` returns `{:error, {:already_started, _}}` | Start unnamed, pass the pid |
| Shared ETS table with a fixed name | Cross-module read/write interleaving | Table per test, owned by the test process |
| `Application.put_env/3` on a shared key | Global mutable state a sibling module reads | Inject config as an argument, or serialize the module |
| SQL Sandbox in `:shared` mode | Shared mode hands one connection to *all* processes | Keep `:manual`; use `Sandbox.allow/3` |
| Files at a fixed path | Two tests clobber one file | `@moduletag :tmp_dir` gives each test its own directory |
| Mox in global mode, `:meck` | Global by construction | Mox private mode |
| `:telemetry` handler with a fixed id | `attach` returns `{:error, :already_exists}` | Handler id derived from `self()`/a ref |

Serializing a module to hide one of these is not a fix — it is the Elixir form of papering over
shared mutable state, and it does not protect you from a sibling `async: true` module touching the
same resource.

### `setup` vs `setup_all` and process ownership

`setup` runs per test, inside the test's lifecycle: anything it starts or checks out is torn down
with the test. `setup_all` runs once in a **separate process that exits before the first test
runs** — anything linked to it dies immediately, and anything it checked out of a connection pool
is not owned by the test processes.

Consequence: **never create database rows in `setup_all`** under the sandbox's `:manual` mode.
Either the checkout dies with the setup process, or you are forced into `:shared` mode, which
forbids `async: true`. Reserve `setup_all` for pure, immutable, cheap-to-hold values.
`on_exit/1` callbacks run in yet another process after the test exits, so they cannot use the
test's sandbox connection or process dictionary.

### `describe`, tags, configuration

```elixir
defmodule Billing.InvoiceTest do
  use ExUnit.Case, async: true
  @moduletag :billing

  describe "finalize/1" do
    setup [:with_draft_invoice]        # describe-scoped

    @tag :slow
    test "emits a receipt", %{invoice: inv} do
      assert {:ok, %{receipt: %{}}} = Billing.finalize(inv)
    end
  end
end
```

`describe` blocks cannot nest — deliberately; nested-context suites are where Obscure Test breeds.
The describe string is a name prefix, so `--only test:"..."` needs the full `"finalize/1 emits a
receipt"`.

```elixir
# test/test_helper.exs
ExUnit.configure(exclude: [:slow, :external])
ExUnit.start()
```

Excluded-by-default plus `mix test --include slow` is the right shape: the expensive tier is
opt-in locally, enabled explicitly by the CI job that owns it.

| Flag | Use |
|---|---|
| `--seed N` / `--seed 0` | Reproduce a failing order from the seed the failing run printed; `0` disables randomization |
| `--trace` | Serial, per-test timing, no timeout. First tool for "which test is slow" |
| `--max-failures N` | Stop after N failures; pair with `--seed` when bisecting a cascade |
| `--only` / `--include` / `--exclude` | `--only` implies exclude-everything-else; `--include` adds back what `ExUnit.configure` excluded |
| `--repeat-until-failure N` | Re-runs up to N times, stopping at the first failure. Recent Elixir (1.17+) — confirm with `mix help test` in your version. The correct first move on a suspected flake |
| `--failed` | Re-run last failures. Triage only, never a gate |
| `--slowest N` | Feeds the slow-test smell pass |

> For suite tiering, sharding, and gate policy, see [../ci-test-orchestration.md](../ci-test-orchestration.md).

## Assertions

### Pattern matching is the idiomatic assertion

```elixir
assert %{status: 200, body: %{"id" => id}} = Req.get!(url)
assert is_binary(id)
```

It beats field-by-field equality on three counts: the failure message shows the **whole** actual
value diffed against the pattern (field-by-field gives Assertion Roulette — one fact per run); it
asserts only what you care about, so adding a response field does not break fifty tests
(Interface Sensitivity); and it binds, so the assertion doubles as extraction.

Failure mode: an over-loose pattern (`assert %{} = resp`, `assert {:ok, _} = call()`) is a Missing
Assertion that reads like a real one. Every pattern must contain something that could plausibly
be wrong.

### Messages, exceptions, logs, IO

```elixir
assert_receive {:job_done, ^job_id}, 500   # waits UP TO 500ms (default 100)
refute_receive {:error, _}, 200            # waits the FULL 200ms — real time, every run
assert_received {:immediate, _}            # mailbox as-is, no wait

assert_raise ArgumentError, ~r/must be positive/, fn -> Money.new(-1) end

import ExUnit.CaptureLog
assert capture_log(fn -> Worker.handle_poison(msg) end) =~ "dropping malformed"

import ExUnit.CaptureIO
assert capture_io([input: "y\n"], fn -> CLI.confirm() end) =~ "Confirmed"
```

A suite full of long `refute_receive`s is slow by construction; prefer `refute_received` after a
synchronization point that guarantees the message would already have arrived. Raise
`assert_receive_timeout` via `ExUnit.configure/1` for CI rather than sprinkling per-call values.

`capture_log` is **not** safe under `async: true` when asserting on another process's output — the
logger is global, so you can capture a sibling module's lines. Use a discriminating substring, or
run that module serially.

### Custom assertions that keep line numbers

A plain helper function reports the failure at the helper's line. Use a macro so the caller's
line is the reported location and ExUnit's structural diff survives:

```elixir
defmacro assert_money(actual, cents, currency) do
  quote do
    assert %Money{amount: unquote(cents), currency: unquote(currency)} = unquote(actual)
  end
end
```

Re-raising `ExUnit.AssertionError` from a function works but loses the diff.

## The OTP Testing Problem

The core issue: the test process and the SUT are different processes, so "the call returned" does
not mean "the work happened."

### Test a GenServer through its public API

```elixir
setup do
  %{counter: start_supervised!({Counter.Server, initial: 0})}   # unnamed; pid passed around
end

test "increments", %{counter: pid} do
  assert :ok = Counter.Server.bump(pid)
  assert 1 = Counter.Server.value(pid)     # public read, not :sys.get_state
end
```

`start_supervised!/1` beats `start_link` + `on_exit`:

| | `start_supervised!` | `start_link` + `on_exit` |
|---|---|---|
| Shutdown | ExUnit terminates it **before** `on_exit` callbacks, in order, waiting for completion | Your callback races the test process exit |
| Crash mid-test | Reported as a test failure with the child's exit reason | The link kills the test with an opaque `EXIT` |
| Leakage | Impossible — the supervisor is per-test | A leaked process survives into the next test (Resource Leakage) |
| Restart semantics | You get a real supervisor, so restarts are testable | Not available |

Use non-bang `start_supervised/1` when the failed start *is* the assertion.

### Deterministic synchronization instead of `Process.sleep`

`Process.sleep(50)` is simultaneously too long (slow suite) and too short (fails on a loaded CI
box). Four replacements, in order of preference:

**1. Flush the mailbox with a synchronous call.** A GenServer processes its mailbox in order, so
any `call` that returns proves every earlier `cast` was handled.

```elixir
:ok = Counter.Server.bump(pid)         # cast internally
assert 1 = Counter.Server.value(pid)   # a call — cannot return before the cast was processed
```

Where no natural read exists, a documented `def sync(pid), do: GenServer.call(pid, :ping)` is a
legitimate seam — cheaper than a sleep and it cannot be wrong.

**2. Monitor and assert the DOWN**, for anything whose completion is "the process ended":

```elixir
ref = Process.monitor(pid)
send(pid, :shutdown)
assert_receive {:DOWN, ^ref, :process, ^pid, :normal}, 1_000
```

**3. Have the SUT tell you.** Pass the test pid in; the code reports completion. This is what
makes fire-and-forget work testable at all.

```elixir
start_supervised!({Importer, notify: self()})
Importer.run(path)
assert_receive {:import_complete, %{rows: 42}}, 2_000
```

**4. `:sys.get_state/1` — last resort.** Synchronous and direct, but it couples the test to the
state struct (Overspecified Software), hangs for the default 5s against a busy server, and
succeeds happily while the *public* behavior is broken. Debug with it; rarely assert with it.

### Testing supervision behavior

```elixir
test "the supervisor restarts a crashed worker" do
  sup = start_supervised!({Workers.Supervisor, name: nil})
  [{_, worker, _, _}] = Supervisor.which_children(sup)
  ref = Process.monitor(worker)

  capture_log(fn ->
    Process.exit(worker, :kill)
    assert_receive {:DOWN, ^ref, :process, ^worker, :killed}, 1_000
  end)

  # the restart is asynchronous — poll with a bounded retry, never sleep
  assert eventually(fn -> [{_, new, _, _}] = Supervisor.which_children(sup); new != worker end)
end
```

Two traps. **Without `capture_log` the SASL crash report floods the output** and the real failure
scrolls off — wrap every intentional crash, or set `@moduletag capture_log: true`. And **the
restart is asynchronous**: the DOWN message proves the death, not the restart. Poll
`which_children/1` with a bounded helper, or have the child register itself and `assert_receive`
the registration.

### Task, Task.Supervisor, and fire-and-forget work

Fire-and-forget work is the biggest single source of Elixir test flake: the test asserts on a side
effect that has not happened yet, and *sometimes* has, on a fast machine.

```elixir
# Untestable as written:
def create_user(attrs) do
  {:ok, user} = Repo.insert(User.changeset(attrs))
  Task.Supervisor.start_child(MyApp.TaskSup, fn -> Mailer.welcome(user) end)
  {:ok, user}
end
```

```elixir
# A. Make it synchronous in test via injected config.
@runner Application.compile_env(:my_app, :task_runner, MyApp.AsyncRunner)
@runner.run(fn -> Mailer.welcome(user) end)
# config/test.exs: config :my_app, task_runner: MyApp.InlineRunner

# B. Return a handle when the asynchrony IS the behavior.
{:ok, task} = Task.Supervisor.async_nolink(MyApp.TaskSup, fn -> Mailer.welcome(user) end)
assert :ok = Task.await(task, 1_000)      # a receive on a known ref, not a sleep
```

A Task spawned by the SUT does not inherit the DB connection — see `Sandbox.allow/3` below, or
the failure surfaces as an apparently random `DBConnection.OwnershipError`.

### Telemetry-based synchronization

Underused and very reliable: attach a handler that forwards a real production telemetry event to
the test process. You synchronize on an event the code emits anyway, adding no test-only seam.

```elixir
setup do
  ref = make_ref()
  test_pid = self()
  id = "test-#{inspect(ref)}"                    # unique id → async-safe

  :telemetry.attach(id, [:my_app, :import, :stop], fn _e, meas, meta, _ ->
    send(test_pid, {:telemetry, ref, meas, meta})
  end, nil)

  on_exit(fn -> :telemetry.detach(id) end)
  %{ref: ref}
end

test "import completes", %{ref: ref} do
  Importer.run_async("fixtures/small.csv")
  assert_receive {:telemetry, ^ref, %{duration: d}, %{rows: 42}}, 2_000
  assert d > 0
end
```

Failure modes: a fixed handler id breaks `async: true`; a missing `detach` leaks the handler into
later tests; and if the code errors before emitting `:stop` you get a bare timeout — attach to the
`:exception` event too so the failure explains itself.

## Mox In Depth

Mox's constraint — **you can only mock a behaviour** — is the feature. Using it forces you to name
the seam as a behaviour, which is exactly Feathers's seam-finding step.

```elixir
defmodule MyApp.PaymentGateway do                    # 1. the behaviour IS the contract
  @callback charge(String.t(), pos_integer()) :: {:ok, map()} | {:error, term()}
end

Mox.defmock(MyApp.MockGateway, for: MyApp.PaymentGateway)   # 2. test/support/mocks.ex
# 3. config/test.exs: config :my_app, :payment_gateway, MyApp.MockGateway

defp gateway, do: Application.get_env(:my_app, :payment_gateway)   # 4. injection point
def checkout(order), do: gateway().charge(order.token, order.cents)
```

```elixir
use ExUnit.Case, async: true
import Mox
setup :verify_on_exit!

test "charges the order total" do
  expect(MyApp.MockGateway, :charge, fn _token, 1_999 -> {:ok, %{id: "ch_1"}} end)
  assert {:ok, _} = MyApp.checkout(%Order{cents: 1_999, token: "tok"})
end
```

| Concept | Semantics | Guidance |
|---|---|---|
| `expect/4` | Exactly N calls (default 1). Extra calls fail immediately; missing calls fail at verify | **Commands** — the interaction is the behavior |
| `stub/3` | Any number of calls, including zero. Never verified | **Queries** — indirect input you need to control |
| `stub_with/2` | Stubs every callback from a module implementing the behaviour | Cheapest Fake: `stub_with(MockRepo, InMemoryRepo)` |
| `verify_on_exit!` | Verifies all `expect`s at test exit | Always. Without it `expect` degrades to `stub` and dead expectations pass silently |
| private mode (default) | Expectations belong to the calling process | **Required for `async: true`** |
| `set_mox_global/0` | Any process may call the mock | Forces `async: false` for the module. Only when you cannot reach the spawning process |
| `allow/3` | Grants another process access to the owner's expectations | The async-safe alternative to global mode |

```elixir
parent = self()
expect(MyApp.MockGateway, :charge, fn _, _ -> {:ok, %{}} end)
{:ok, pid} = start_supervised({Billing.Worker, notify: parent})
allow(MyApp.MockGateway, parent, pid)      # pid may now use parent's expectations
```

When the process is spawned *inside* the SUT and you never see its pid, `allow/3` accepts a
function resolving to the pid lazily; otherwise you fall back to global mode and lose `async`.

**Failure mode.** Mox verifies that you called the collaborator, never that the collaborator's
real implementation behaves that way. A suite that mocks the gateway everywhere and never
contract-tests the real one passes straight through a breaking API change.

> For the dummy/stub/spy/mock/fake taxonomy and the don't-mock-what-you-don't-own rule, see [../test-doubles-and-mocking.md](../test-doubles-and-mocking.md).

## Bypass — The HTTP Boundary

Bypass runs a real Cowboy server on a random port, so you assert on real HTTP requests.

```elixir
setup do
  bypass = Bypass.open()
  %{bypass: bypass, url: "http://localhost:#{bypass.port}"}
end

test "posts the charge", %{bypass: bypass, url: url} do
  Bypass.expect(bypass, "POST", "/v1/charges", fn conn ->
    {:ok, body, conn} = Plug.Conn.read_body(conn)
    assert body =~ "amount=1999"
    Plug.Conn.resp(conn, 200, ~s({"id":"ch_1"}))
  end)

  assert {:ok, %{"id" => "ch_1"}} = MyApp.StripeGateway.charge(url, "tok", 1_999)
end
```

`Bypass.expect/4` requires at least one call, `Bypass.stub/4` does not, and `Bypass.down/1`
simulates a dead endpoint — the correct way to test connection-error handling.

| Bypass when | Mox when |
|---|---|
| Testing **your HTTP client module**: URLs, headers, encoding, status handling, retries, timeouts | Testing a **caller** that needs a canned result |
| The failure you fear is at the wire level (wrong content-type, unescaped query param) | The failure you fear is in your own branching |
| You need real timeout / connection-refused behavior | The boundary is already covered elsewhere |

Pass the base URL into the client rather than setting it with `Application.put_env` — the env
write makes the module unsafe for `async: true`. Bypass is a Fake of the network, and Fakes drift
from the real API; pair it with a contract test.

> For contracts against real dependencies, see [../contract-and-integration-testing.md](../contract-and-integration-testing.md).

## Ecto And The SQL Sandbox

```elixir
# test/support/data_case.ex
setup tags do
  pid = Ecto.Adapters.SQL.Sandbox.start_owner!(MyApp.Repo, shared: not tags[:async])
  on_exit(fn -> Ecto.Adapters.SQL.Sandbox.stop_owner(pid) end)
  :ok
end
```

| Mode | Meaning | `async: true`? |
|---|---|---|
| `:manual` | The checking-out process owns the connection; others must be explicitly allowed | **Yes** |
| `{:shared, pid}` | *Every* process without its own connection uses `pid`'s connection | **No — never** |
| `:auto` | No sandbox; real commits | Only in a dedicated, serialized integration test |

`async: true` with shared mode is a **correctness bug, not a style issue**: shared mode is global
to the repo, so an unrelated concurrent module's queries land on your connection inside your
transaction. Symptoms are unrepeatable failures that move as tests are added. The
`shared: not tags[:async]` guard above is mandatory, not idiomatic decoration.

### `allow/3` for processes you do not own

Any process the SUT spawns — Task, GenServer, LiveView, channel, an inline Oban job — starts with
no connection:

```elixir
{:ok, pid} = start_supervised({Importer, []})
Ecto.Adapters.SQL.Sandbox.allow(MyApp.Repo, self(), pid)
```

Phoenix wires the common cases through the `Phoenix.Ecto.SQL.Sandbox` plug and its
`metadata_for/2` helper — that is what lets `ConnCase`, `ChannelCase`, and LiveView tests work in
`:manual` mode, by passing the owner through connection metadata. For Oban, use `Oban.Testing`
with inline/manual testing mode so jobs run in the test process rather than in a pool worker.

### The ownership-timeout failure mode

```
** (DBConnection.OwnershipError) owner #PID<0.412.0> timed out because it owned
   the connection for longer than 15000ms
** (DBConnection.OwnershipError) cannot find ownership process for #PID<0.517.0>
```

The first means one test held the connection past `:ownership_timeout` — usually a real
`Process.sleep`, an unbounded `receive`, or a genuinely slow query; raise the timeout only after
ruling those out. The second is almost always a missing `Sandbox.allow/3`, and the pid in the
message is the process you forgot.

> For fixture strategy and mystery-guest elimination, see [../fixture-management.md](../fixture-management.md).

## Factories

ExMachina is the default; the discipline that matters is `build` vs `insert`.

```elixir
defmodule MyApp.Factory do
  use ExMachina.Ecto, repo: MyApp.Repo

  def user_factory do
    %User{name: "User", email: sequence(:email, &"user-#{&1}@example.com"), role: :member}
  end

  def admin_factory, do: struct!(user_factory(), %{role: :admin})
  def invoice_factory, do: %Invoice{total_cents: 1_999, user: build(:user)}  # build → one INSERT
end
```

| Call | Cost | Use |
|---|---|---|
| `build(:user)` | In-memory struct | Changeset tests, pure functions, associations inserted with a parent |
| `build(:user, role: :admin)` | Same | Overrides are the trait mechanism |
| `insert(:user)` | One round trip | Only when the SUT reads from the DB |
| `params_for(:user)` | Attrs map, no DB | Controller/LiveView form params |
| `insert_list(10, :user)` | Ten round trips | Usually a smell — assert on 2 unless testing pagination |

`insert` is the slowest line in most Elixir suites. A suite that inserts a full object graph per
test has a General Fixture and will be slow forever.

Hand-rolled alternative, worth it when you want no dependency:

```elixir
def user(attrs \\ %{}) do
  %{name: "User", email: "u#{System.unique_integer([:positive])}@example.com"}
  |> Map.merge(Map.new(attrs))
  |> MyApp.Accounts.register_user!()      # through the real API
end
```

Building fixtures through the production API rather than `Repo.insert!` on a raw struct means
fixtures cannot construct states the application never produces. That is the highest-value rule in
Elixir fixture design.

> For factory/builder API design, traits, and referential integrity, see [../fixture-framework-design.md](../fixture-framework-design.md).

## Phoenix Testing Layers

| Layer | Case template | Exercises | Cost |
|---|---|---|---|
| Request | `ConnCase` | Router, plugs, auth pipeline, controller, rendering | Low |
| Channel | `ChannelCase` | Socket auth, join, `handle_in/out`, push semantics | Low |
| LiveView | `ConnCase` + `Phoenix.LiveViewTest` | Mount, real server-side state, event handlers, rendered HTML, redirects | Medium |
| Browser E2E | Wallaby / Playwright | JS, real browser | High |

```elixir
test "rejects an unauthenticated create", %{conn: conn} do
  conn = post(conn, ~p"/api/invoices", %{amount: 100})
  assert json_response(conn, 401)["error"] == "unauthorized"
end

test "broadcasts on new message", %{socket: socket} do
  {:ok, _, socket} = subscribe_and_join(socket, "room:1", %{})
  ref = push(socket, "new_msg", %{"body" => "hi"})
  assert_reply ref, :ok, %{id: _}
  assert_broadcast "new_msg", %{body: "hi"}
end
```

```elixir
test "filtering narrows the list", %{conn: conn} do
  insert(:invoice, status: :paid)
  insert(:invoice, status: :draft)
  {:ok, view, html} = live(conn, ~p"/invoices")
  assert html =~ "2 invoices"

  view |> element("form#filters") |> render_submit(%{filter: %{status: "paid"}})
  assert has_element?(view, "[data-test=invoice-row]", "paid")
  refute has_element?(view, "[data-test=status-draft]")

  view |> element("a", "New invoice") |> render_click()
  assert_patch(view, ~p"/invoices/new")
end

test "redirects when unauthorized", %{conn: conn} do
  assert {:error, {:redirect, %{to: "/login"}}} = live(conn, ~p"/admin")
end
```

`follow_redirect/2` continues a controller-level redirect into the next request;
`assert_patch`/`assert_redirect` cover LiveView-internal navigation.

LiveView tests sit in the integration tier and are **unusually good value**: real server-side
state, real event handlers, real rendered HTML — with no browser, webdriver, or JS engine, so they
are fast and non-flaky by construction. A LiveView app should carry far fewer browser E2E tests
than a React app of the same size, because this tier absorbs most journey coverage. Not covered:
client hooks, browser-side effects of JS commands, CSS, real layout. Select with `data-test`
attributes for the same reason you would in Cypress.

> For web UI automation architecture and selector schemas, see [../ui/index.md](../ui/index.md).

## Property-Based Testing

```elixir
use ExUnitProperties

property "encode/decode round-trips" do
  check all msg <- message_generator(), max_runs: 200 do
    assert {:ok, ^msg} = Codec.decode(Codec.encode(msg))
  end
end

defp message_generator do
  gen all id <- StreamData.positive_integer(),
          body <- StreamData.string(:printable, max_length: 200),
          tags <- StreamData.list_of(StreamData.atom(:alphanumeric), max_length: 5) do
    %Message{id: id, body: body, tags: tags}
  end
end
```

StreamData ships shrinking, so a failure reduces to a minimal counterexample automatically, and
the printed seed makes it reproducible with `mix test --seed N` — unlike ad-hoc randomness.
StreamData has no built-in state-machine DSL; for command sequences against a model, PropEr's
`proper_statem`/`proper_fsm` is the mature BEAM option, callable from ExUnit via the PropCheck
wrapper.

> For invariant discovery, generator design, and shrinking, see [../property-based-testing.md](../property-based-testing.md).
> For state-machine models and command sequences, see [../model-based-testing.md](../model-based-testing.md).

## Coverage And Mutation

`mix test --cover` is built in (`:cover`-based, line coverage). ExCoveralls is the usual upgrade
for reporting and thresholds:

```elixir
test_coverage: [tool: ExCoveralls],
preferred_cli_env: [coveralls: :test, "coveralls.html": :test],
```

```json
{ "coverage_options": { "minimum_coverage": 80 },
  "skip_files": ["test/support/", "lib/my_app_web/telemetry.ex"] }
```

Both measure line coverage only — rung 2 on the Adequacy Ladder. Elixir makes this especially
misleading: a `with` chain's `else` branch can be entirely unexercised while the module reports
95%.

**Mutation testing in Elixir is thin.** Honestly stated: `muzak` (Devon Estes) is the notable
tool, with a free version and a commercial pro version; `exavier` exists but has seen little
maintenance. Neither approaches Stryker or mutmut in operator coverage or CI ergonomics. Do not
promise a mutation score on an Elixir project before confirming the tool runs on your Elixir/OTP
version.

The portable fallback is **manual defect seeding**: take the highest-risk module, hand-inject
10–20 realistic defects one at a time (flip a comparison, swap `&&`/`||`, drop a guard, change a
default, reorder clauses), run the scoped suite, record the kill rate. Ten seeded defects tell you
more than a coverage percentage.

> For mutation operators, equivalent mutants, and capture-recapture estimation, see [../defect-seeding-and-mutation-testing.md](../defect-seeding-and-mutation-testing.md).
> For what each coverage criterion proves, see [../coverage-and-adequacy.md](../coverage-and-adequacy.md).

## Doctests

```elixir
@doc """
    iex> Money.new(1999) |> Money.to_string()
    "$19.99"

    iex> Money.new(-1)
    ** (ArgumentError) amount must be non-negative
"""
```

```elixir
defmodule MyApp.MoneyTest do
  use ExUnit.Case, async: true
  doctest MyApp.Money
end
```

Cheap, high-value, self-verifying documentation: the example cannot rot, because the suite fails
when it does. Keeping them from becoming brittle: only pure deterministic functions (no
timestamps, UUIDs, pids, or map iteration order); assert on `inspect` output only where it is
stable across Elixir versions and `@derive Inspect` changes; keep them illustrative rather than
exhaustive — edge cases belong in the test file, and a module with 40 doctests has moved its suite
into its docs. `doctest MyApp.Money, except: [to_string: 1]` excuses one non-executable example.

## Common Elixir Test Smells

| Smell | Looks like | Why it hurts | Fix |
|---|---|---|---|
| **Over-mocking with Mox** | A behaviour + defmock wrapping a pure calculation | Asserts that you called a function, not that the result is right; changing the collaborator cannot fail the test | Call the pure function; reserve Mox for I/O boundaries |
| **`Process.sleep` synchronization** | `Process.sleep(100)` before an assertion | Slow *and* flaky; the value is superstition | Sync call, monitor+DOWN, completion message, or telemetry |
| **`setup_all` DB state** | `setup_all do insert(:account) end` | The setup process dies first; rows vanish or force `:shared` mode and kill `async` | Move to `setup`; keep `setup_all` pure |
| **Asserting on log output** | `assert capture_log(...) =~ "user created"` | Logs are not a contract; wording changes break it, and under `async` you may capture another module's line | Assert the return value or a telemetry event; keep log assertions only where the line *is* the deliverable |
| **Blanket `async: false`** | Every case template says `async: false` | Hides a shared-state defect and doubles runtime forever | Find the actual shared resource and isolate it per test |
| **`:sys.get_state` assertions** | `assert %{count: 1} = :sys.get_state(pid)` | Couples to the state struct; passes while the public API is broken | Assert through the public read API |
| **Global Mox by default** | `setup :set_mox_global` in the base case | Serializes the whole suite | Private mode + `allow/3` |
| **`Repo.insert!` on raw structs in fixtures** | Bypasses changesets | Builds states the app cannot produce; tests pass on impossible data | Fixtures through the context API |
| **`insert_list(50, ...)` in setup** | Bulk inserts for a one-record assertion | General Fixture; dominates runtime | Insert the minimum; prefer `build` |
| **Bare-match assertion** | `assert {:ok, _} = call()` as the only assertion | Missing Assertion in disguise | Match the payload shape that matters |

> For the full smell catalog and named refactorings, see [../test-smells-and-refactorings.md](../test-smells-and-refactorings.md).

## Symptom → Cause → Fix

| Symptom | Likely cause | Fix |
|---|---|---|
| `OwnershipError: cannot find ownership process` | A spawned process (Task, GenServer, Oban, LiveView) has no sandbox connection | `Sandbox.allow(Repo, self(), pid)`, or Oban inline testing mode |
| `OwnershipError: owner timed out` | A test held the connection past `:ownership_timeout` — usually a sleep or unbounded receive | Remove the wait; raise the timeout only after |
| Passes alone, fails in the suite | Shared state: named process, ETS, `put_env`, sandbox `:shared` | Isolate per test; check `async` + mode |
| Passes locally, fails in CI | Timing assumption; CI is slower and more parallel | Deterministic sync; raise `assert_receive_timeout` globally |
| `{:error, {:already_started, pid}}` from `start_supervised!` | A named process survived a prior test, or two async modules collide on the name | Start unnamed; pass the pid |
| `:telemetry.attach` → `{:error, :already_exists}` | Fixed handler id under `async`, or a missing detach | Unique id + `on_exit` detach |
| A Mox `expect` never fails though the call never happened | `verify_on_exit!` missing from `setup` | `setup :verify_on_exit!` |
| Mox "no expectation defined" from inside a Task | The spawned process is not allowed | `Mox.allow/3` with that pid |
| Output drowned in crash reports | Intentional crash without log capture | `@moduletag capture_log: true` |
| `assert_receive` times out only under load | Real work is async; the timeout is a guess | Synchronize on a telemetry `:stop` or explicit completion message |
| Test order changes the outcome | Order dependence from leaked state | Reproduce with the printed `--seed`, then find the leak |
| Suite slow while CPU sits idle | Too many `async: false` modules, or `insert`-heavy fixtures | Audit each `async: false`; convert `insert` → `build` |
| LiveView test fails on a stale element | An `element/2` reference captured before a re-render | Re-select immediately before acting; never hold an element across events |

> For flake classification and quarantine policy, see [../flaky-tests-and-determinism.md](../flaky-tests-and-determinism.md).
> For reproduction protocol, bisection, and heisenbugs, see [../test-debugging-and-triage.md](../test-debugging-and-triage.md).
