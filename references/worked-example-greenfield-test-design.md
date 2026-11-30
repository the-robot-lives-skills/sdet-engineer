# Worked Example: Greenfield Test Design

A full pass of the `design-test-strategy` workflow over a new polyglot service, followed by the
`author-tests` workflow for its two highest-risk surfaces. Read it when you are standing up testing
for a system that does not have any yet and want to see the artifacts — filled risk table, layer
allocation, pairwise set, fuzz harness, factory API, CI tiers — rather than the method. Every table
below is populated with the actual values the decision produced, and every rejected alternative is
stated next to the choice that beat it.

> For the method these steps instantiate, see [agent-playbook.claude-code.md](agent-playbook.claude-code.md) (workflows 3 and 4).
> For rehabilitating a suite that already exists, see [worked-example-legacy-suite-rehab.md](worked-example-legacy-suite-rehab.md).

## The System

`Provisioning` issues and revokes time-bounded access grants for a multi-tenant product. Greenfield,
three weeks of code, no tests beyond a `hello_world_test.exs`.

| Piece | Stack | Responsibility |
|---|---|---|
| `provisioning_api` | Elixir 1.17 / Phoenix 1.7 / Postgres 16 | Grant lifecycle, permission rules, request validation |
| `provisioning_admin` | TypeScript 5 / React 19 / Vite | Reviewer UI for approving and revoking grants |
| `expiry_worker` | Python 3.12 | Nightly job that expires stale grants |
| `libgrant_token` | C11, vendored | Parses the legacy `GT1` token format still issued by the old system |
| IdP | External | OIDC provider; supplies subject identity and group claims |
| Notifier | External | HTTP webhook fan-out; downstream systems learn about grant changes here |

Grant lifecycle:

```
requested ──approve──► approved ──activate──► active ──revoke──► revoked
    │                     │                     │
    └──────reject─────────┴──────expire─────────┴──expire──► expired
```

Rules the domain claims to enforce:

1. Only a reviewer with `grants:approve` on the grant's resource may approve, and never their own request.
2. `revoked` and `expired` are terminal. Nothing leaves them.
3. A grant whose `expires_at` has passed may not be approved or activated.
4. At most one `active` grant per `(subject_id, resource_id)`.
5. Every transition writes an audit row in the same transaction as the state change.

---

## Step 1 — System Map

| Surface | Detail |
|---|---|
| **Entry points** | `POST /grants` (request), `POST /grants/:id/approve`, `POST /grants/:id/revoke`, `GET /grants` (admin list), OIDC callback, `/healthz` |
| **External deps** | IdP (OIDC discovery, JWKS, token exchange), Notifier (`POST /events`, at-least-once, no ordering guarantee) |
| **Persistent state** | `grants`, `grant_audit`, `tenants`, `subjects`, `resources`, `role_bindings` (Postgres); a Redis cache of decoded JWKS |
| **Async boundaries** | Notifier delivery (Oban queue, retries with backoff); nightly `expiry_worker` (cron, separate process, same DB); JWKS refresh timer |
| **Trust boundaries** | Browser → API (session cookie), IdP → API (signed JWT), legacy issuer → `libgrant_token` (**untrusted bytes**), API → Notifier (outbound HMAC) |

### Silent-failure surfaces

This is the finding that drives the rest of the plan.

| Failure | How it surfaces | Class |
|---|---|---|
| A grant that should have been revoked stays `active` | Nothing. No alert, no error, no user complaint — the holder keeps working. Discovered at the next SOC 2 access review, or by an incident. | **Silent** |
| A grant expires a day early | The holder files a ticket within minutes. | Loud |
| The approval button is mislabeled "Aprove" | A reviewer mentions it in Slack. | Loud |
| `libgrant_token` reads past the end of a buffer | Sometimes a crash, sometimes a wrong subject id parsed out of adjacent heap. | **Silent (the bad half)** |
| The nightly job crashes at row 3 of 40,000 | Nothing — the job exits nonzero into a cron log no one reads, and 39,997 grants silently do not expire. | **Silent** |
| Notifier is down | Oban retries, dashboards go red. | Loud |

The asymmetry is the whole strategy: **a loud failure is already tested by production.** Test
investment buys the most where there is no other detector, so detectability enters the risk score as
a first-class term rather than as a footnote to impact.

---

## Step 2 — Risk Scoring

Scales, stated so the numbers mean something:

| Term | 1 | 3 | 5 |
|---|---|---|---|
| **Likelihood** (defect ships here) | Trivial logic, one author | Moderate branching | Concurrency, arithmetic on time, or hand-rolled parsing |
| **Impact** (blast radius if wrong) | Cosmetic | One tenant degraded | Cross-tenant data exposure or unrevoked access |
| **Detectability** (how *hard* to notice; higher = worse) | Fails within seconds, visibly | Caught by dashboards within a day | Fails silently; found only by audit or breach |

`Score = L × I × D`. Ties break on **D** first — when two components carry the same risk, buy the
one nobody would notice failing.

| # | Component | L | I | D | Score | Investment |
|---|---|---|---|---|---|---|
| 1 | Grant state machine + transition guards | 4 | 5 | 5 | **100** | Heaviest. Model-based + property tests |
| 2 | Permission rules (role × resource × action) | 3 | 5 | 5 | **75** | Exhaustive generated matrix |
| 3 | Nightly expiry job | 3 | 4 | 5 | **60** | Property test on the predicate + frozen-clock integration |
| 4 | `libgrant_token` parser | 4 | 5 | 3 | **60** | Continuous fuzzing + sanitizers |
| 5 | OIDC integration | 3 | 5 | 2 | **30** | Contract-shaped fake + failure injection + nightly live smoke |
| 6 | Grant request validation | 4 | 3 | 2 | **24** | Equivalence partitioning → pairwise |
| 7 | Notifier delivery | 4 | 2 | 3 | **24** | Consumer-driven contract + failure injection |
| 8 | Admin UI approval flow | 4 | 3 | 1 | **12** | 3 E2E journeys + component tests |

### What detectability changed

Ranking by impact alone puts four components at `I=5` and gives no order among them, and it puts
OIDC in the top tier:

| Component | Impact-only rank | Risk-scored rank | Why it moved |
|---|---|---|---|
| OIDC integration | 1–4 (tied) | **5** | Broken OIDC means nobody can log in. That is a five-minute detection with or without tests. Buying deep OIDC unit tests buys a detector you already own. |
| Nightly expiry job | 5 | **3** | Impact 4, but a silent no-op for 40,000 rows is invisible for as long as nobody audits. Detectability 5 pushes it above the parser. |
| `libgrant_token` | 1–4 (tied) | **4** | Real risk, but roughly half its failures are crashes, which are loud. |
| Admin UI | 6–7 | **8** | Its bugs are visible to the person holding the mouse. |

Sanity check on the conclusion: components 1–3 account for 235 of the 385 total score and will get
roughly 60% of the initial test budget. That is the intended shape.

> For scoring variants and how to set thresholds, see [test-prioritization-and-triage.md](test-prioritization-and-triage.md).

---

## Step 3 — Suite Shape

**There is no single shape for this system, and forcing one is the common mistake.** A shape is a
claim about where a component's bugs live. These four components have different answers.

| Component | Shape | Rationale | Rejected alternative |
|---|---|---|---|
| `provisioning_api` domain | **Pyramid** | The domain is pure function-shaped logic — guards, predicates, permission resolution — over rich state. Bugs live in the logic, and the logic is cheap to reach directly. Thousands of fast tests are affordable and each one is precise. | Trophy. Would push guard testing into controller tests, where a single case costs a DB round trip and a wrong answer is reported as "409 Conflict" rather than "approve/2 allowed a self-approval." |
| `provisioning_admin` (React) | **Trophy** | The UI has almost no logic of its own: it renders server state and posts an action. Its real defects are integration-shaped — wrong query key, stale cache after mutation, a form that submits `role: undefined`. Unit tests over a component with no logic assert on the renderer, not the product. | Pyramid. Would generate a pile of "renders the label" tests with high coverage and near-zero mutation score. |
| `expiry_worker` (Python) | **Thin pyramid, wide base of one** | A single meaningful pure function (`should_expire?`) plus a driver loop. Property-test the function hard, integration-test the loop once against a real DB and a frozen clock. There is no middle layer worth building. | Full pyramid. There is not enough structure to layer. |
| `libgrant_token` (C) | **Fuzz-first** | Adversarial input over a hand-written parser. A hand-picked example suite explores the inputs the author already thought of, which is exactly the set that has no bugs. | Unit-test-first. Kept, but demoted to regression duty for crashes the fuzzer already found. |

Global shape mandates ("everything is 70/20/10") fail here for a mechanical reason: the ratio is a
consequence of where bugs live, not a policy input. A polyglot system with four failure profiles has
four ratios.

> For the shape catalog and the criteria behind each, see [test-strategy-and-architecture.md](test-strategy-and-architecture.md).

---

## Step 4 — Layer Allocation

Rule applied throughout: **prove behavior at the lowest layer that can prove it; give every seam
exactly one integration test that proves the wiring.**

| Component | Layer | What goes here | Target | Runtime budget | Owner |
|---|---|---|---|---|---|
| API domain | Unit (`async: true`) | Guards, predicates, permission resolution, changesets, token decoding | ~340 | 12 s | Backend |
| API domain | Property / stateful | Lifecycle model, uniqueness invariant, expiry predicate | 6 properties | 45 s | Backend |
| API context | Integration (DB, sandboxed) | Ecto transactions, audit-row atomicity, uniqueness index under conflict | ~70 | 40 s | Backend |
| API boundary | Controller | AuthN/AuthZ plug wiring, status codes, JSON shape | ~45 | 25 s | Backend |
| API ↔ Notifier | Contract (Pact consumer) | Request shape + provider states | 5 interactions | 8 s | Backend |
| API ↔ IdP | Fake + injection | Discovery, JWKS rotation, expired/invalid token, timeout, 5xx, malformed body | ~18 | 15 s | Backend |
| Admin UI | Component (Vitest + RTL) | Approval form: validation, disabled states, optimistic update rollback | ~30 | 20 s | Frontend |
| Admin UI | E2E (Cypress) | 3 journeys against a seeded stack | 3 specs | 90 s | Frontend |
| Expiry worker | Unit / property (Hypothesis) | `should_expire?` predicate | 1 property + 8 examples | 10 s | Data |
| Expiry worker | Integration | Full run against Postgres with frozen clock, including mid-run failure | 4 | 30 s | Data |
| `libgrant_token` | Unit (Unity) | Valid vectors + every crash the fuzzer has ever found | ~55 | 2 s | Platform |
| `libgrant_token` | Fuzz (libFuzzer) | Out of band | 1 target | 30 min/night | Platform |

PR-blocking total: **~4 min 40 s**. Fuzzing and mutation testing are deliberately outside it.

---

## Step 5 — Technique Selection

### 5.1 Grant state machine → stateful model-based testing

**Why:** five states, seven transitions, three guards, and an external clock. The defect class is
*reachability* — an illegal state arrived at through a legal-looking sequence. Example-based tests
enumerate the sequences the author imagined.

**Rejected:** a table-driven transition test (`{from, event, to}` rows). It verifies each edge in
isolation and cannot express "no sequence of length ≤ 6 reaches `active` with `expires_at` in the
past," which is the actual requirement.

Model, using PropCheck (PropEr's Elixir wrapper):

```elixir
defmodule Provisioning.GrantStateMachineTest do
  use ExUnit.Case
  use PropCheck
  use PropCheck.StateM
  alias Provisioning.{Grants, TestClock}

  defstruct grants: %{}, now: 0   # id => %{state:, subject:, resource:, expires_at:}

  def initial_state, do: %__MODULE__{}

  def command(%__MODULE__{grants: g}) when map_size(g) == 0,
    do: {:call, Grants, :request, [subject(), resource(), ttl()]}

  def command(%__MODULE__{grants: g}) do
    ids = Map.keys(g)
    frequency([
      {3, {:call, Grants, :request, [subject(), resource(), ttl()]}},
      {3, {:call, Grants, :approve, [oneof(ids), reviewer()]}},
      {2, {:call, Grants, :activate, [oneof(ids)]}},
      {2, {:call, Grants, :revoke, [oneof(ids), reviewer()]}},
      {2, {:call, TestClock, :advance, [range(1, 7200)]}}
    ])
  end
```

Preconditions keep the generator on legal ground; postconditions and the invariant are where the
requirements live:

```elixir
  def precondition(%{grants: g}, {:call, Grants, :approve, [id, r]}),
    do: g[id].state == :requested and g[id].subject != r
  def precondition(%{grants: g}, {:call, Grants, :activate, [id]}),
    do: g[id].state == :approved
  def precondition(_, _), do: true

  def postcondition(s, {:call, Grants, :activate, [id]}, {:ok, grant}) do
    # INVARIANT 3: an expired grant never activates
    grant.state == :active and s.grants[id].expires_at > s.now
  end
  def postcondition(s, {:call, Grants, :approve, [id, _]}, {:ok, _}),
    do: s.grants[id].state != :revoked   # INVARIANT 2: terminal is terminal
  def postcondition(_, _, _), do: true

  def invariant(%{grants: g}) do
    active = for {_, %{state: :active} = x} <- g, do: {x.subject, x.resource}
    # INVARIANT 4: at most one active grant per subject+resource
    length(Enum.uniq(active)) == length(active)
  end

  property "grant lifecycle upholds its invariants" do
    forall cmds <- commands(__MODULE__) do
      TestClock.reset()
      {history, state, result} = run_commands(__MODULE__, cmds)
      (result == :ok) |> when_fail(IO.inspect({history, state, result})) |> collect(length(cmds))
    end
  end
end
```

**The bug it found on day two.** Shrunk counterexample, 4 commands:

```
1. Grants.request(sub_1, res_1, ttl: 3600)      → id_1, state :requested, expires_at t+3600
2. TestClock.advance(4000)                       → now = t+4000
3. Grants.approve(id_1, reviewer_1)              → :ok, state :approved
4. Grants.activate(id_1)                         → :ok, state :active   ← postcondition fails
```

`approve/2` guarded on `state == :requested` and `activate/1` guarded on `state == :approved`.
Neither checked `expires_at`, because the developer's mental model was "the nightly job expires
things" — and the nightly job only expires grants in `requested` or `active`, not `approved`. So a
request that expires while sitting in a reviewer's queue becomes a permanently active grant. No
example test written from the state diagram would produce this: it requires the clock to move
*between* two transitions, which a per-edge test never does.

Fix: an `expired?/1` guard in both transitions, plus `approved` added to the worker's sweep. Both
covered by the model afterwards — the property is the regression test.

> For generator design, shrinking, and when a property restates the implementation, see [property-based-testing.md](property-based-testing.md) and [model-based-testing.md](model-based-testing.md).

### 5.2 Permission rules → generated authorization matrix

**Why:** the rule set is a total function over `role × resource_kind × action`. Any cell you forget
to classify defaults to *something*, and the dangerous default is "allow." The test must fail when
a new role appears, not when someone remembers to add a case.

**Rejected:** hand-written `test "editor cannot approve"` cases. They cover the cells someone
thought of; a new `auditor` role added in a later PR silently inherits whatever the resolver's
fallback clause does.

```elixir
defmodule Provisioning.AuthzMatrixTest do
  use Provisioning.DataCase, async: true
  alias Provisioning.{Authz, Roles, Resources}

  @actions [:request, :approve, :revoke, :list, :export]

  # Explicit classification of every cell. :allow | :deny
  @matrix %{
    {:viewer,   :repo}           => %{request: :allow, approve: :deny,  revoke: :deny,  list: :allow, export: :deny},
    {:editor,   :repo}           => %{request: :allow, approve: :deny,  revoke: :allow, list: :allow, export: :deny},
    {:reviewer, :repo}           => %{request: :allow, approve: :allow, revoke: :allow, list: :allow, export: :allow},
    {:owner,    :admin_console}  => %{request: :allow, approve: :allow, revoke: :allow, list: :allow, export: :allow},
    # ... 20 more cells
  }

  test "every role × resource pair is classified" do
    expected = for r <- Roles.all(), k <- Resources.kinds(), do: {r, k}
    assert MapSet.new(expected) == MapSet.new(Map.keys(@matrix)),
           "unclassified pairs: #{inspect(MapSet.difference(MapSet.new(expected), MapSet.new(Map.keys(@matrix))))}"
  end

  for {{role, kind}, expectations} <- @matrix, {action, verdict} <- expectations do
    test "#{role} on #{kind} may #{if verdict == :allow, do: "", else: "not "}#{action}" do
      subject = insert(:subject, role: unquote(role))
      resource = insert(:resource, kind: unquote(kind), tenant: subject.tenant)
      assert Authz.permit?(subject, unquote(action), resource) == unquote(verdict == :allow)
    end
  end
end
```

The `every role × resource pair is classified` test is the load-bearing one: adding `:auditor` to
`Roles.all()` turns the suite red at the point the role is introduced, with a message naming the
missing cells. 5 roles × 5 kinds × 5 actions = 125 generated cases, ~1.9 s.

Deliberate cost: 125 test names in the report. Accepted — a permission regression is score-75 risk
and the names are what makes a failure readable without opening the file.

> For the pattern generally, and for cross-tenant abuse cases layered on top, see [security-testing.md](security-testing.md).

### 5.3 Grant request validation → equivalence partitioning, then pairwise

Six parameters on `POST /grants`. Values after equivalence partitioning (`duration` collapses a
continuous range into three classes with boundary cases split out and tested separately):

| Parameter | Values | Count |
|---|---|---|
| `tenant_plan` | free, pro, enterprise | 3 |
| `resource_kind` | repo, dataset, endpoint, admin_console | 4 |
| `requested_role` | viewer, editor, owner | 3 |
| `duration` | ephemeral (≤1h), standard (≤30d), perpetual | 3 |
| `justification` | absent, present | 2 |
| `requester_is_member` | true, false | 2 |

Exhaustive: `3 × 4 × 3 × 3 × 2 × 2 = 432` cases at ~35 ms each = 15 s of PR time for one endpoint.

All-pairs target: the sum of `|Vi| × |Vj|` over all 15 parameter pairs =
`12+9+9+6+6 + 12+12+8+8 + 9+6+6 + 6+6 + 4 = 119` pairs to cover. The lower bound on rows is the
largest single product, `3 × 4 = 12`.

Constraints (these are why the generator is not free-running):

```
IF [tenant_plan] = "free"           THEN [duration] <> "perpetual";
IF [resource_kind] = "admin_console" THEN [tenant_plan] = "enterprise";
IF [requester_is_member] = "false"   THEN [requested_role] <> "owner";
```

PICT produces **18 rows** covering all 119 satisfiable pairs — a 24× reduction. The set is
*generated once and committed*, not regenerated per run; a regenerated matrix means a different
failing row on every CI run and a bug you cannot bisect.

```
# test/fixtures/grant_request_pairs.csv  (generated 2026-09-05 by PICT 3.7.4; regenerate deliberately)
plan,kind,role,duration,justification,member
free,repo,viewer,ephemeral,absent,true
free,dataset,editor,standard,present,false
pro,admin_console,owner,perpetual,present,true    # rejected: admin_console requires enterprise
enterprise,admin_console,owner,perpetual,present,true
...
```

```elixir
@pairs "test/fixtures/grant_request_pairs.csv" |> File.read!() |> CSV.decode!(headers: true)

for {row, i} <- Enum.with_index(@pairs) do
  test "request validation row #{i}: #{inspect(row)}" do
    result = Grants.validate_request(params_from(row))
    assert result == ExpectedOracle.verdict(row)
  end
end
```

Note the oracle: pairwise gives you *inputs*, never expected outputs. `ExpectedOracle.verdict/1`
encodes the six documented rejection rules independently of the implementation. Without an
independent oracle a pairwise suite degenerates into a change detector.

> For IPOG, n-wise selection, and the cases where pairwise is provably insufficient, see [combinatorial-testing-oats.md](combinatorial-testing-oats.md).

### 5.4 Legacy token parser → coverage-guided fuzzing

**Why:** `libgrant_token` is 600 lines of C doing length-prefixed field parsing on attacker-reachable
bytes. Its defect classes — OOB read, integer overflow on a length field, unterminated string — are
exactly what a coverage-guided fuzzer plus sanitizers finds automatically and what example tests
find never.

**Rejected:** "write more unit tests with weird inputs." The author's weird inputs and the author's
bugs come from the same imagination.

```c
// fuzz/fuzz_gt1_parse.c — build: clang -g -O1 -fsanitize=fuzzer,address,undefined
#include <stdint.h>
#include <stdlib.h>
#include "grant_token.h"

int LLVMFuzzerTestOneInput(const uint8_t *data, size_t size) {
  if (size < 4 || size > 64 * 1024) return 0;      /* mirror the caller's own bounds */

  gt_token_t tok;
  gt_status_t st = gt_parse(data, size, &tok);

  if (st == GT_OK) {
    /* Assert the parser's own postconditions; a fuzzer with no oracle only finds crashes. */
    if (tok.subject_len > size) __builtin_trap();
    if (tok.subject == NULL && tok.subject_len != 0) __builtin_trap();
    if (tok.expires_at < 0) __builtin_trap();
    gt_token_free(&tok);
  }
  return 0;
}
```

Setup that makes it actually work:

| Element | Value | Why |
|---|---|---|
| Sanitizers | ASan + UBSan (`-fsanitize=address,undefined`), `-fno-sanitize-recover=all` | ASan finds the OOB reads that otherwise return plausible garbage. UBSan finds the `len * sizeof(x)` overflow. |
| Seed corpus | 40 real `GT1` tokens scrubbed from staging, plus 12 hand-written near-misses | Random bytes never reach past the magic-number check. Seeds are the difference between 3% and 70% coverage in the first minute. |
| Dictionary | `GT1`, field tags, `=`, `;`, base64 alphabet | Lets the mutator produce structurally interesting inputs. |
| Budget | 30 min/night per target + 10 min on PRs touching `libgrant_token/` | Fuzzing on every PR is a runtime tax with a nondeterministic result. |
| Corpus storage | `cmin`-reduced corpus committed to an artifact bucket, restored at job start | Without it, every run restarts from zero coverage. |

Crash → regression loop, which is where the value gets banked:

1. Fuzzer writes `crash-8f2a...`; ASan reports `heap-buffer-overflow READ 1` in `gt_read_field:214`.
2. `./fuzz_gt1_parse -minimize_crash=1 crash-8f2a...` → 11 bytes.
3. The minimized input becomes a permanent Unity test, committed under `test/regression/`:

```c
void test_gt1_truncated_field_length_does_not_read_past_end(void) {
  const uint8_t input[] = {'G','T','1',0x01, 0xFF,0xFF, 's','u','b',0x00, 0x2A};
  gt_token_t tok;
  TEST_ASSERT_EQUAL(GT_ERR_TRUNCATED, gt_parse(input, sizeof(input), &tok));
}
```

4. The crash input is also added back to the seed corpus, so the fuzzer never re-explores it.

Common failure mode to avoid: keeping crashes only as corpus files. They then run only under the
nightly fuzz job, which people disable when it goes red on an unrelated flake. Regression tests in
the PR suite are what make a fix permanent.

> For structure-aware fuzzing, crash dedup, and continuous-fuzzing operations, see [fuzz-testing.md](fuzz-testing.md). For the C toolchain specifics, see [stacks/c-cpp-unity.md](stacks/c-cpp-unity.md).

### 5.5 OIDC and Notifier → contracts, with different answers

The two external dependencies look symmetric and are not.

| | Notifier | IdP (OIDC) |
|---|---|---|
| Who owns the provider | Us, another team | A third party |
| Can we run provider verification against it? | Yes | **No** — nobody at the IdP vendor will run our Pact verification in their pipeline |
| Approach | Consumer-driven contract (Pact), verified in the provider's CI | Contract-*shaped* fake built from the published spec + nightly live smoke against the real discovery document and JWKS |

Pact consumer test for the Notifier, with provider states:

```elixir
test "notifies on revocation", %{pact: pact} do
  pact
  |> given("a subscriber exists for tenant acme")   # provider state
  |> upon_receiving("a grant revoked event")
  |> with_request(method: :post, path: "/events",
       headers: %{"content-type" => "application/json", "x-signature" => term(~r/^v1=[a-f0-9]{64}$/, "v1=" <> String.duplicate("a", 64))},
       body: %{type: "grant.revoked", grant_id: like("g_123"), tenant: "acme", revoked_at: iso8601()})
  |> will_respond_with(202, body: %{accepted: true})
  |> execute(fn -> assert :ok = Provisioning.Notifier.publish(revoked_event()) end)
end
```

The contract test proves the *shape*. It proves nothing about behavior when the shape is honored and
the network is not, which is the majority of production incidents. So each boundary also gets three
failure-injection tests, using Bypass for a real local socket:

| Injection | Notifier expectation | IdP expectation |
|---|---|---|
| Timeout (no response within budget) | Oban job retries with backoff; grant state unchanged; no duplicate audit row | Login returns 503 with a retry-able error; no session created |
| 5xx | Same retry path; after `max_attempts` the job lands in `discarded` and alerts | Cached JWKS still serves; no crash loop |
| Malformed body (HTML error page where JSON was promised) | Parse failure is treated as a delivery failure, not as success | Token verification fails **closed**, never open |

The last row is the one worth writing first: a JSON decoder that raises inside a `rescue` block which
returns `{:ok, :unverified}` is a real and repeated production defect class.

> For provider states, the can-I-verify test, and service virtualization, see [contract-and-integration-testing.md](contract-and-integration-testing.md).

### 5.6 Admin UI → three E2E journeys plus component tests

| Test | Kind | Why this kind |
|---|---|---|
| Reviewer approves a pending grant | E2E | Crosses session, list query, mutation, cache invalidation, and the audit row. Nothing below E2E proves that chain. |
| Reviewer revokes an active grant and sees the row leave the active list | E2E | Same, plus cache invalidation on a different query key — the classic React Query defect. |
| Reviewer without `grants:approve` sees the button disabled and the API refuses | E2E | Authorization enforced in two places; the test's job is to prove they agree. |
| Approval form: empty justification disables submit | Component | Pure form logic. An E2E for this costs 30 s to test a `disabled` attribute. |
| Approval form: server 409 rolls back the optimistic row | Component | Needs a controlled server response; MSW gives it in 40 ms. |
| Approval form: duration select rejects `perpetual` on a free tenant | Component | Same rule as pairwise row 3, asserted client-side. |

Selector schema, fixed before the first spec: every interactive element carries `data-cy`, namespaced
`data-cy="grant-row"`, `data-cy-id="<grant_id>"`, `data-cy-state="active"`. No test may select by
class, text, or DOM position. A lint rule enforces it from day one, which is the only time enforcing
it is free.

Fixture seams, exposed by the API in `MIX_ENV=test` only, gated on three conditions (non-prod env,
seed token header, feature flag):

```
POST /__test__/seed        {tenant, subjects[], resources[], grants[]} → ids
POST /__test__/session     {subject_id} → session cookie   (bypasses the IdP entirely)
POST /__test__/reset       {tenant}  → truncates that tenant's rows only
```

`__test__/session` is what keeps the E2E suite at 90 s: no journey pays for an OIDC round trip, and
OIDC itself is covered once, in its own spec, at its own layer.

> For the selector contract, seam design, and session reuse, see [ui/selector-schema.md](ui/selector-schema.md), [ui/fixture-seams.md](ui/fixture-seams.md), and [ui/jump-to-sut.md](ui/jump-to-sut.md).

### 5.7 Nightly expiry job → property test plus frozen-clock integration

The production design decision comes first, and it is driven entirely by testability: **the worker
takes `now` as a parameter.** It does not call `datetime.now()`.

```python
# expiry_worker/policy.py  — no I/O, no clock
def should_expire(grant: Grant, now: datetime) -> bool:
    if grant.state in TERMINAL:            # revoked, expired
        return False
    return grant.expires_at <= now
```

```python
# expiry_worker/run.py
def run(session, now: datetime, batch: int = 500) -> ExpiryReport: ...
```

`now` is threaded from the cron entry point (`run(session, now=datetime.now(timezone.utc))`) down
through every layer. This is a *production* code decision made for a test reason, and it is the
single highest-leverage one on this list: without it, every expiry test is either a `freezegun`
monkeypatch (which patches the module you remembered and not the one the ORM uses) or a `sleep`.

**Rejected:** `freezegun`. It works until a dependency reads the clock through a path the patch does
not cover — `psycopg`'s `now()` server-side, or a C extension. Injection has no such failure mode.

```python
@given(
    expires_at=st.datetimes(min_value=EPOCH, max_value=FAR),
    now=st.datetimes(min_value=EPOCH, max_value=FAR),
    state=st.sampled_from(list(GrantState)),
)
def test_expiry_predicate_properties(expires_at, now, state):
    g = Grant(state=state, expires_at=expires_at.replace(tzinfo=timezone.utc))
    result = should_expire(g, now.replace(tzinfo=timezone.utc))

    assert result is False or state not in TERMINAL          # terminal is terminal
    if state not in TERMINAL:
        assert result == (g.expires_at <= now.replace(tzinfo=timezone.utc))
    # monotonic: once expirable, always expirable
    if result:
        assert should_expire(g, now.replace(tzinfo=timezone.utc) + timedelta(seconds=1))
```

Integration test covering the silent-failure mode identified in step 1 — a mid-run crash:

```python
def test_run_is_resumable_and_reports_partial_progress(session, seeded_40k_grants):
    fixed = datetime(2026, 3, 1, 3, 0, tzinfo=timezone.utc)
    with fail_after_n_batches(session, n=3):
        report = run(session, now=fixed, batch=500)
    assert report.status == "partial"
    assert report.expired == 1500 and report.error is not None    # NOT a silent zero
    report2 = run(session, now=fixed, batch=500)                  # resume
    assert report2.expired == 38_500
    assert count_active_past_due(session, fixed) == 0
```

> For pytest fixture scoping, Hypothesis profiles, and the `datetime` timezone traps, see [stacks/python-pytest.md](stacks/python-pytest.md).

---

## Step 6 — Fixture Architecture

Designed on day one, before the first test. Retrofitting a factory layer over 400 existing tests is
the most expensive avoidable cost at this stage.

### Object graph and factory API

Every test needs the same spine: `tenant → subject → resource → grant`. ExMachina factories with
traits, and **no test constructs a struct by hand**:

```elixir
defmodule Provisioning.Factory do
  use ExMachina.Ecto, repo: Provisioning.Repo

  def tenant_factory do
    %Tenant{name: sequence(:tenant_name, &"tenant-#{ns()}-#{&1}"), plan: :pro}
  end

  def subject_factory do
    %Subject{external_id: sequence(:sub, &"sub-#{ns()}-#{&1}"), role: :viewer, tenant: build(:tenant)}
  end

  def grant_factory do
    subject = build(:subject)
    %Grant{
      state: :requested,
      subject: subject,
      resource: build(:resource, tenant: subject.tenant),   # referential integrity by construction
      expires_at: DateTime.add(TestClock.now(), 3600, :second)
    }
  end

  # Traits, applied as functions rather than as string keys
  def active(g),   do: %{g | state: :active,  activated_at: TestClock.now()}
  def expired(g),  do: %{g | state: :active,  expires_at: DateTime.add(TestClock.now(), -60, :second)}
  def revoked(g),  do: %{g | state: :revoked, revoked_at: TestClock.now()}
  def enterprise(g), do: %{g | resource: %{g.resource | tenant: build(:tenant, plan: :enterprise)}}
end

# usage: insert(:grant) |> active()          insert(:grant) |> expired() |> enterprise()
```

Rules enforced by review:

| Rule | Reason |
|---|---|
| A factory sets only what referential integrity and NOT NULL require | Otherwise it becomes a General Fixture and every test mentions data irrelevant to it |
| A test overrides exactly the attributes its assertion depends on | Makes the relevant data visible in the test body — the Mystery Guest fix |
| Traits are composable functions, never a `type: :active_expired_enterprise` enum | Enum traits combinatorially explode; functions compose |
| No factory reads the wall clock | `TestClock.now()` is injected and settable per test |

### Tenant isolation

Every factory-created row descends from a tenant, and every query in the app is tenant-scoped. One
test asserts the negative case explicitly, because tenant isolation is the highest-impact silent
failure in the system:

```elixir
test "list/1 never returns another tenant's grants" do
  mine = insert(:grant); theirs = insert(:grant)     # distinct tenants by construction
  assert [g] = Grants.list(mine.subject.tenant_id)
  assert g.id == mine.id
  refute theirs.id in Enum.map(Grants.list(mine.subject.tenant_id), & &1.id)
end
```

### Sequences under parallel runs

ExMachina sequences are per-process counters, so two partitions of `mix test --partitions 4` both
produce `tenant-1`. Under a unique index that is a partition-dependent failure that reproduces
locally only 25% of the time — the worst diagnostic profile there is. Namespace them:

```elixir
defp ns, do: System.get_env("MIX_TEST_PARTITION", "0")
# → tenant-0-1, tenant-2-1: unique across partitions, still readable in a failure message
```

The same rule applies to the Cypress and pytest sides: any generated unique value carries the
partition/worker id (`PYTEST_XDIST_WORKER`, `CYPRESS_SHARD`).

### Sandbox mode, and the `async: true` consequence

| Test class | Sandbox mode | `async:` | Consequence |
|---|---|---|---|
| Unit / context / controller | `:manual`, transaction rolled back per test | `true` | ~455 tests on 8 cores in 40 s. This is the reason the domain layer is affordable. |
| E2E (Cypress against a running server) | Shared connection via `Phoenix.Ecto.SQL.Sandbox` plug, or a dedicated non-sandboxed DB | **`false`** | The browser is a separate OS process and cannot see an uncommitted transaction. Sharing the sandbox connection serializes those specs. |
| Expiry-worker integration | Real committed rows in a scratch schema, truncated in teardown | n/a | The job's own transaction boundaries are part of what is under test; wrapping it in an outer transaction would test a different program. |

The tradeoff, stated so nobody rediscovers it in month three: **E2E specs cannot be `async`**, so E2E
count is a direct multiplier on wall-clock time. That is a second, independent reason the E2E budget
is three journeys, not thirty.

### Determinism

`Faker` seeded per test from the test name hash, and the seed printed in the failure header:

```elixir
setup ctx do
  seed = :erlang.phash2(ctx.test)
  :rand.seed(:exsss, {seed, seed, seed})
  on_exit(fn -> if ctx[:failed], do: IO.puts("faker seed: #{seed}") end)
end
```

Unseeded fakers produce a suite that fails once a month on the one name containing an apostrophe.

### One factory of record

Three factory layers in three languages drift, and the drift shows up as an E2E failure that is
really a fixture disagreement. The rule here:

| Side | How it gets data | Owner |
|---|---|---|
| Elixir | `Provisioning.Factory` — **canonical** | Backend |
| Cypress / TS | `cy.task('seed', {...})` → `POST /__test__/seed` → the Elixir factory | Backend owns the seam, frontend owns the call sites |
| Python worker tests | Same `/__test__/seed` endpoint via a thin `seed()` helper; property tests build plain dataclasses locally (no DB, no factory needed) | Data |
| TS component tests | MSW handlers built from JSON fixtures **exported** by an Elixir mix task from the same factories (`mix test.export_fixtures`) | Backend generates, frontend consumes |

There is exactly one definition of "an active enterprise grant." When it changes, the export task
regenerates the JSON and the component tests break loudly at the point of change.

> For the strategy table behind these choices, see [fixture-management.md](fixture-management.md); for building the trait/export layer, [fixture-framework-design.md](fixture-framework-design.md).

---

## Step 7 — CI Tiering

| Tier | Trigger | Contents | Budget | Blocking |
|---|---|---|---|---|
| **Pre-commit** | `git commit` hook | Format, Credo, ESLint (incl. selector rules), ruff, `clang-format` | 8 s | Yes, locally |
| **PR fast** | Every push | Elixir unit + property (fast profile, 25 runs) + Unity C unit | 1 m 10 s | **Yes** |
| **PR full** | Every push, parallel to fast | API integration + controller + contract + component (Vitest) + Python | 2 m 40 s | **Yes** |
| **PR E2E** | Every push | 3 Cypress journeys against a compose stack | 1 m 40 s | **Yes** (3 specs is small enough to keep blocking) |
| **Merge queue** | Pre-merge, on the merged tree | PR full + E2E re-run + Pact provider verification + `mix test --partitions 4 --seed random` | 5 m | **Yes** |
| **Nightly** | 02:00 | libFuzzer 30 min/target · mutation testing on `grants/` and `authz/` · property profile at 5,000 runs · load profile · live OIDC smoke against the real IdP | 90 m | **No** — files a ticket |
| **Weekly** | Sunday | Full mutation run across the API · dependency audit · corpus `cmin` and re-commit | 4 h | No |

Placement reasoning for the two out-of-band items:

- **Fuzzing is not blocking** because its result is a function of wall-clock budget, not of the diff.
  A fuzz job that finds a crash on PR #400 and not on PR #401 has told you nothing about PR #401. Its
  output is tickets and new corpus entries; its *regression tests* are what block.
- **Mutation testing is not blocking on the full suite** because a 40-minute run cannot gate a
  10-minute review cycle, and because equivalent mutants make the score noisy at the margin. Blocking
  form, once a baseline exists: incremental mutation on changed files only, with a "no *new* survivors
  in changed lines" gate — a delta check, never an absolute threshold.

Gate policy: block only on deterministic signals. A test that has been quarantined for flake reports
but does not block, and carries a ticket with an owner and an expiry date; quarantine without an
expiry date is deletion with extra steps.

> For sharding, test-impact selection, and quarantine mechanics, see [ci-test-orchestration.md](ci-test-orchestration.md) and [flaky-tests-and-determinism.md](flaky-tests-and-determinism.md). For pipeline runtime and caching itself, see **devops-engineer**.

---

## Step 8 — Build First

Day-one order. The argument for the order is the silent-failure asymmetry from step 1: buy detectors
where no other detector exists, and buy the ones that keep paying as the code grows.

| # | What | Why here | Effort |
|---|---|---|---|
| 1 | **Authorization matrix** (§5.2) | Score-75 silent failure. It is a *completeness* test, so it keeps working as roles are added instead of decaying — the only test on this list that gets stronger with time. One afternoon. | 4 h |
| 2 | **Grant state-machine model** (§5.1) | Score-100 silent failure, and the highest-yield test in the plan: it found a real 4-step reachability bug on day two. Writing it also forces the transition guards to be extracted into testable functions, which improves the production code. | 1.5 d |
| 3 | **Factory + sandbox + seed endpoint** (§6) | Nothing after this point is cheap without it, and everything written before it will be rewritten to use it. Deliberately third rather than first: items 1 and 2 need only a thin slice of it, and building the full layer before knowing what tests need is how General Fixtures are born. | 1 d |
| 4 | **Fuzz target + seed corpus + ASan build** (§5.4) | Long-running asset. Every night it runs it is worth more than the night before, so the earliest start dominates. Cheap to stand up, then unattended. | 0.5 d |
| 5 | **Notifier Pact + the three failure injections at each boundary** (§5.5) | Both integrations are about to be built against. A contract written after two consumers exist is a negotiation instead of a spec. | 1 d |
| 6 | **Expiry predicate property + resumability integration test** (§5.7) | Requires the clock-injection refactor, which is easier now than after the worker grows. | 0.5 d |
| 7 | **Pairwise validation set** (§5.3) | Score-24, loud failures, and the endpoint's parameters are still moving. Generating the matrix before the parameters settle means regenerating it. | 0.5 d |
| 8 | **3 E2E journeys + component tests** (§5.6) | Lowest risk score, highest per-test cost, and the UI is the piece most likely to be redesigned in month two. | 1.5 d |

Items 1 and 2 close the loop opened in step 1: they are precisely the two surfaces whose failures are
invisible — a permission that silently allows, and a grant that silently stays active.

Ordering principle worth taking away: **not risk order, but risk order adjusted for decay.** Item 1
outranks item 2 on effort-to-value despite a lower risk score because it is self-maintaining. Item 8
sits last not only because its score is 12 but because tests written against a UI that is about to
change are written twice.

---

## Step 9 — What This Plan Does Not Cover

Stated explicitly, because unstated gaps get read as covered.

| Not covered | Accepted risk | Compensating control |
|---|---|---|
| Load and soak testing | Unknown behavior above ~200 rps; the nightly job's behavior at 10× current row count is untested | Nightly load profile at 2× projected peak from week 4; row-count alert at 500k |
| Postgres failover / partial network partition | A partition mid-transaction could leave a grant state change without its audit row | Audit row written in the same transaction (enforced by one integration test); a daily reconciliation job compares `grants` against `grant_audit` and alerts on divergence |
| The IdP's own correctness | We do not test that the IdP issues correct claims | Fail-closed token verification (tested); nightly live smoke against discovery + JWKS |
| Browser matrix beyond Chromium | Safari-specific rendering or cookie behavior in the admin UI | Admin UI is internal, Chrome-mandated by policy; revisit if that changes |
| Accessibility conformance | Admin UI is not WCAG-audited | `axe-core` assertion added to each of the 3 E2E journeys as a floor; a real audit is a separate engagement — see **web-accessibility** |
| Localization / non-ASCII identity data | Subject names with combining characters or RTL text are untested through the parser and the UI | One property test on `libgrant_token` over arbitrary UTF-8 subject bytes; UI deferred |
| Upgrade / data-migration testing | Schema migrations are tested only by running them forward on an empty DB | Add a migration test against a production-shaped snapshot before the first migration that touches `grants` |
| Multi-region and clock skew between API and worker | Two hosts disagreeing on `now` by >30 s could expire a grant early | Both read time from the DB (`select now()`) rather than from the host clock; single integration test asserts the source |

---

## What Transfers

| Move | Restated generically |
|---|---|
| **Detectability as a first-class scoring term** | Rank by `L × I × D`, not by impact. Test investment buys detection; where a loud detector already exists, tests buy less. |
| **Silent-failure inventory before anything else** | Before layering or tooling, list the failures that produce no signal. That list is the strategy. |
| **Per-component suite shapes** | A shape is a claim about where bugs live. Different components have different answers; a global ratio mandate is a category error. |
| **The completeness test** | Wherever a rule set is a total function over enumerable dimensions, generate the cases and add one test asserting every cell is classified. New dimensions then fail at introduction. |
| **Pairwise needs an independent oracle** | Combinatorial reduction gives inputs. Without an independently derived expected output, the suite is a change detector. |
| **Testability as a production design decision** | Clock injection, seed endpoints, and extracted guards are production changes made for test reasons and justified on their own merits. Name them as such rather than smuggling them in. |
| **Crash → minimized → committed regression** | A fuzzer finding is not banked until it is a deterministic test in the blocking tier. |
| **Fixture architecture on day one, but only the slice needed** | Build the factory layer third — early enough that tests do not get rewritten, late enough that it is not a General Fixture. |
| **One factory of record across languages** | Generate the other languages' fixtures from the canonical one. Three hand-maintained factory layers drift, and the drift is reported as an E2E flake. |
| **Order by risk adjusted for decay** | Prefer tests that get stronger as the code grows over tests that need maintenance to stay true. |
| **Write down what is not covered** | An unstated gap is read as a covered one, by everyone, forever. |
