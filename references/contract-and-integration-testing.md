# Contract And Integration Testing

This file covers what "integration test" should mean when it's used precisely, why integration
suites rot into an ice-cream cone, consumer-driven contract testing (Pact) end to end, schema
compatibility checks, service virtualization and its drift hazard, testcontainers, database and
message/event integration, and boundary failure injection. Read it when two or more processes,
services, or an external system must agree on a contract and you need evidence of that
agreement without running the whole system in CI.

## Defining Integration Testing Precisely

"Integration test" is not a technique — it's a label for the *level* at which units are wired
together, and it is meaningless without a scope statement. Two suites both called "integration
tests" can differ by three orders of magnitude in runtime and by whether they catch wire-format
bugs at all. Before writing one, answer three questions:

1. **What is integrated?** Which real code paths run — your service's HTTP layer, your ORM
   against a real database, two of your own services over the network?
2. **What is stubbed?** Which boundaries are replaced — a third-party API, a sibling team's
   service, a queue?
3. **What does a green run prove, and what does it not prove?**

### Scope-declaration template

Put this as a comment block at the top of every integration test file or suite:

```
# INTEGRATION SCOPE
# Real:    HTTP router, controller, service layer, Postgres (testcontainer, same major
#          version as prod)
# Stubbed: payments-service (WireMock, recorded from staging 2026-08-01), SendGrid (no-op)
# Proves:  request → DB write → response shape is correct end to end
# Does NOT prove: payments-service actually accepts this payload (see
#          contract-and-integration-testing.md's Pact section — that's covered by
#          contracts/payments-consumer.pact)
```

Without this, a suite drifts silently: someone stubs one more collaborator each sprint until
"integration test" means "unit test with extra setup," and nobody notices until a real
cross-service bug reaches production untested.

> For the double taxonomy used to decide what "stubbed" means precisely (stub vs fake vs mock),
> see [test-doubles-and-mocking.md](test-doubles-and-mocking.md).

## The Integration Test Trap

Integration tests are seductive: they're easy to write (spin up the app, hit an endpoint, assert
a status code), they catch real bugs (wiring mistakes, serialization bugs, missing routes), and
they require no design discipline. That's exactly why suites drift into an **ice-cream cone** —
inverted pyramid, heavy at the top — instead of the pyramid described in
`test-strategy-and-architecture.md`. The mechanism:

- Every new feature gets its logic tested via one more full-stack integration test because it's
  the path of least resistance — no seams to design, no doubles to configure — so nobody pushes
  the branch/edge-case matrix down to unit tests.
- Integration tests are slow (real I/O) and fewer people run them locally, so failures are found
  late, in CI, batched with other people's changes — expensive to bisect.
- Integration tests are also brittle in a different way than unit tests: shared test data,
  ordering dependencies, and real timing introduce flake (see
  `flaky-tests-and-determinism.md`), which trains people to re-run instead of fix, which hides
  real failures.

**The discipline:** one integration test per seam, to prove the wiring — that the router hits
the controller, that the ORM's query maps to the schema you think you have, that JSON encoding
round-trips. Push every *behavioral* variant (edge cases, business-rule branches, error
conditions) down to unit tests against the same seam's collaborators, exercised via test doubles
or in-process fakes. If you find yourself adding a fourth integration test to cover a fourth
branch of the same function, that's a signal the branch logic belongs in a unit test, not another
full-stack round trip.

| Layer | What it proves | Count relative to layer below |
|---|---|---|
| Unit | Behavior of one component in isolation | Many |
| Integration (per seam) | The wiring across a boundary is correct | One or few per seam |
| E2E | A user journey survives the whole stack | Very few |

> For layer allocation and the pyramid/trophy/honeycomb tradeoffs this discipline sits inside,
> see [test-strategy-and-architecture.md](test-strategy-and-architecture.md).

## Consumer-Driven Contract Testing

**The problem it solves:** you can't run every dependent service in CI to test that your API
change doesn't break a consumer, and you can't wait for a shared staging environment to find out.

**The model:**

1. The **consumer** writes a test against a mock of the provider, asserting the exact request it
   will send and the exact response shape it needs back. Running this test generates a **pact**
   — a JSON contract file recording those interactions.
2. The consumer publishes the pact to a **broker** (Pact Broker, or a hosted equivalent),
   tagged with the consumer's version and branch.
3. The **provider**, independently, runs a **verification** step: it replays each interaction
   from every pact that names it, against a real running instance of the provider, and checks the
   actual response matches what the consumer expects. Verification results are published back to
   the broker.
4. Before deploying either side, a **can-i-deploy** check queries the broker: "has every pact
   version this consumer/provider currently relies on been verified against what's about to go
   live?" If not, the deploy is blocked.

**What this catches:** wire-format drift — a provider renames a field, changes a type, drops a
field a consumer required, or a consumer starts sending a shape the provider no longer accepts.
It catches this *before* either side deploys, without running the other side's full test suite.

**What this does not catch:** semantic or behavioral drift. A contract test verifies that
`GET /orders/42` returns a JSON object shaped `{id, status, total}` — it does not verify that
`status` transitions correctly through a state machine, that `total` is computed correctly, or
that pagination behaves right at the boundary. Those are the provider's own unit and integration
tests' job. Consumer-driven contracts prove the two sides can still talk; they do not prove
either side is right.

### Pact workflow end to end

Consumer test (JS, `pact-js`, condensed):

```js
const { PactV3, MatchersV3 } = require('@pact-foundation/pact');
const { like, eachLike } = MatchersV3;

const provider = new PactV3({ consumer: 'order-ui', provider: 'orders-api' });

it('gets an order by id', () => {
  provider
    .given('order 42 exists') // provider state
    .uponReceiving('a request for order 42')
    .withRequest({ method: 'GET', path: '/orders/42' })
    .willRespondWith({
      status: 200,
      body: { id: like(42), status: like('shipped'), total: like(19.99) },
    });

  return provider.executeTest(async (mockServer) => {
    const res = await fetch(`${mockServer.url}/orders/42`);
    expect((await res.json()).status).toBe('shipped');
  });
});
```

Running this writes `pacts/order-ui-orders-api.json` and (with `pact-js`'s publish step, or a CI
job) pushes it to the broker with the consumer's git SHA and branch tag.

Provider verification (JS, `pact-js` provider side; the same shape exists for
`pact-jvm`/`pact-go`/`pact_broker` clients in other stacks):

```js
const { Verifier } = require('@pact-foundation/pact');

new Verifier({
  provider: 'orders-api',
  providerBaseUrl: 'http://localhost:4000',
  pactBrokerUrl: process.env.PACT_BROKER_URL,
  publishVerificationResult: true,
  providerVersion: process.env.GIT_SHA,
  stateHandlers: {
    'order 42 exists': async () => {
      await seedOrder({ id: 42, status: 'shipped', total: 19.99 });
    },
  },
}).verifyProvider();
```

Then, before either side deploys:

```bash
pact-broker can-i-deploy \
  --pacticipant orders-api --version "$GIT_SHA" \
  --to-environment production
```

**Versioning and branches:** tag published pacts and verification results with branch names
(`main`, `develop`) so `can-i-deploy` can ask "is the version of orders-api on `main` compatible
with every consumer currently deployed to production" rather than comparing arbitrary SHAs.

**Provider states are the hardest part to keep honest.** A provider state
(`'order 42 exists'`) is a string contract between the consumer's expectation and the provider's
`stateHandlers` setup code — nothing type-checks that the string means the same thing on both
sides, or that the provider's handler actually produces the state the consumer assumed. Drift
here is silent: the consumer test still passes (it's against a mock), and the provider
verification still passes (the handler ran *some* setup) — but if the handler's fixture doesn't
match what the consumer's assertions assume, both sides are green while lying. Mitigation:
provider-state handlers should build state through the same code path the real system uses
(the actual write API, not a hand-crafted DB insert), and provider-state names should be
reviewed like any other shared interface, not left to consumer-team discretion.

> For test-double vocabulary — the consumer's `PactV3` mock is best understood as a spy/mock
> hybrid — see [test-doubles-and-mocking.md](test-doubles-and-mocking.md).

## Schema-Level Compatibility Testing

Contract tests check *usage* (these specific requests/responses match). Schema compatibility
checks catch *structural* drift independent of any specific test case — useful because a
contract test suite only knows about the fields it happened to exercise.

- **OpenAPI**: diff two spec versions with `oasdiff` or `openapi-diff` in CI; fail the build on a
  breaking change (removed field, narrowed enum, required field added) unless explicitly
  allow-listed for a major version bump.
- **JSON Schema**: run compatibility checks (e.g. via `json-schema-diff-validator`) between the
  schema a producer is about to publish and the schema currently live — same idea, structural
  diff instead of behavioral replay.
- **Protobuf**: `buf breaking` against the previous commit's `.proto` files — catches field
  renumbering, type changes, and removed fields that would break wire compatibility even though
  protobuf is often (wrongly) assumed to be automatically safe.
- **Avro**: schema registries (Confluent Schema Registry, Apicurio) enforce compatibility mode
  (`BACKWARD`, `FORWARD`, `FULL`) at registration time — a producer cannot register a
  schema that breaks the configured mode.

**Backward vs forward compatibility:**

| Mode | Guarantees | Typical use |
|---|---|---|
| Backward | New schema can read data written with the old schema | Consumers upgrade before producers |
| Forward | Old schema can read data written with the new schema | Producers upgrade before consumers |
| Full | Both | Rolling deploys with no ordering guarantee between producer/consumer upgrade |

**How schema checks and contract tests complement each other:** a schema check is a structural
diff run once per change, cheap, and catches every field-level break regardless of whether any
test happens to touch that field. A contract test is a behavioral replay against a specific
consumer's actual usage, and catches things schema diffing can't — a field is still present and
type-compatible, but the provider now returns `null` for it in a case the consumer depends on
being populated. Run both: schema compatibility as a fast, blanket CI gate; contract tests for
the usage patterns that actually matter to real consumers.

## Service Virtualization / Stubs At The Boundary

WireMock (JVM, also runnable standalone), MSW (JS, intercepts at the network layer), and
Elixir's Bypass (a real local Plug endpoint) let you run integration tests against a fake HTTP
server standing in for a third party you can't call in CI (rate-limited, costs money, has no
sandbox, or is simply unreliable).

**Record-and-replay:** capture real request/response pairs from a sandbox or staging call once,
then replay them as canned stub responses. Fast to set up, and behaviorally accurate at the
moment of recording.

**The drift hazard:** the recorded stub is a snapshot. The real service can change its response
shape, add required headers, change error codes, or deprecate a field, and the recorded stub
will happily keep serving the old shape forever — tests stay green while the integration is
silently broken in production.

**Mitigation:** a scheduled job (nightly or weekly, not per-PR — this hits real external
infrastructure) that replays the *same* recorded requests against the real staging (or sandboxed
production) service and diffs the live response against the recorded stub. Alert on drift; this
is the automated version of periodically re-recording a Pact-style contract against reality, for
integrations too coarse or too external to be a proper consumer-driven contract.

> For per-stack stub tooling (Bypass, MSW, WireMock idioms), see
> [test-doubles-and-mocking.md](test-doubles-and-mocking.md) and the relevant
> [stacks/](../references) file for your language.

## Testcontainers And Real Dependencies

**The rule:** use the real dependency for anything whose behavior you depend on *subtly* — SQL
semantics your ORM might paper over, index behavior, transaction isolation levels, lock
contention, Kafka's exactly-once/at-least-once delivery nuances. Use a fake or in-memory
substitute only where you depend on a *simple, well-specified contract* — a key-value cache used
purely as `get`/`set`, where an in-memory map genuinely behaves the same way for your test's
purposes.

A concrete failure mode from getting this backwards: an in-memory fake repository "finds" a
record by exact object equality or a naive linear scan, while the real Postgres query silently
does case-insensitive collation or truncates a `varchar(255)`. Tests pass against the fake and
fail — or worse, silently misbehave — against the real database.

**Testcontainers** (Java/Go/JS/Python/.NET libraries; same idea everywhere) spin up the real
dependency in Docker for the duration of a test run — real Postgres, real Kafka, real Redis —
and tear it down after.

```java
@Testcontainers
class OrderRepositoryTest {
  @Container
  static PostgreSQLContainer<?> pg =
      new PostgreSQLContainer<>("postgres:16-alpine");

  @Test
  void findsByStatus() {
    var repo = new OrderRepository(pg.getJdbcUrl());
    repo.insert(new Order(1, "shipped"));
    assertThat(repo.findByStatus("shipped")).hasSize(1);
  }
}
```

**Startup-cost management** — a fresh container per test class is often too slow:

- **Container reuse**: Testcontainers' `withReuse(true)` (opt-in, requires
  `testcontainers.reuse.enable=true` in config) keeps a container alive across test runs on a
  dev machine instead of restarting it every run.
- **Singleton pattern**: start one container in a static/module-level initializer shared by every
  test class in the suite, rather than one per class — pay the startup cost once per CI job, not
  once per class.
- **Per-suite lifecycle with per-test isolation**: keep the container alive for the whole suite,
  but isolate each test's data — a transaction rolled back after each test (see the SQL Sandbox
  pattern in `fixture-management.md`), or a truncate-between-tests step, so tests don't leak
  state into each other despite sharing the container.

## Database Integration Testing

- **Migrations tested as code**: run the actual migration tool (Ecto migrations, Flyway,
  Liquibase, Alembic) against a fresh real database as part of the test suite, not just
  `schema.sql`-style snapshot loading. A snapshot load skips exactly the step most likely to be
  broken — the migration itself — and won't catch a migration that fails against real production
  data shapes or an irreversible step someone forgot to guard.
- **Same engine, same version as production.** SQLite-for-tests-Postgres-for-prod is a classic
  trap: SQLite's type affinity, lack of real `ENUM`/array types, and different JSON functions
  hide bugs that only manifest against real Postgres. Run the real engine at the real major
  version via testcontainers or a local service container in CI.
- **ORM abstraction hiding engine differences**: an ORM's query builder can generate valid SQL
  against SQLite that Postgres rejects (or vice versa) — implicit type coercion, case-sensitivity
  of `LIKE`, or `NULL` ordering in `ORDER BY` are the recurring offenders. An ORM-level test that
  passes proves the ORM call didn't raise; it does not prove the generated SQL means what you
  think against the production engine. When in doubt, log and inspect the generated SQL once
  during test authoring.

> Liquibase-specific schema-ownership conventions for this monorepo live outside this skill —
> see the project's own deployment docs; this file covers the testing discipline, not the
> tooling choice.

## Message / Event-Driven Integration

- **Contract testing async messages**: Pact has a message-pact mode (and PactFlow/Pact Broker
  support async contracts) — instead of request/response, the "provider" is the message
  producer, and verification replays a handler function against a recorded message payload
  rather than making an HTTP call.
- **Schema registries** (Confluent Schema Registry for Avro/Protobuf, or a JSON Schema registry)
  enforce that a producer cannot publish a message shape a subscribed consumer's compatibility
  mode would reject — this is the async analog of the OpenAPI/protobuf schema checks above.
- **Consumer idempotency tests**: assert explicitly that processing the same message twice (same
  message ID / idempotency key) produces the same end state as processing it once — most
  message brokers guarantee at-least-once delivery, so duplicate delivery is not an edge case,
  it is the normal case.
- **Ordering and duplicate-delivery tests**: for partitioned/sharded topics, write a test that
  delivers messages out of order (or replays an already-processed one) and asserts the consumer
  either enforces ordering via a sequence/version check or is provably commutative — don't take
  "the broker preserves order" as a substitute for testing what your consumer does when it
  doesn't.

## In-Process vs Out-Of-Process Integration

| Approach | What it proves | What it doesn't |
|---|---|---|
| In-process (app's router/HTTP layer invoked directly in the test process, no socket) | Routing, middleware, serialization, and handler logic are wired correctly | Actual network behavior — TLS, real timeouts, load balancer / proxy config, process boundaries |
| Out-of-process (real deployed or containerized instance, real socket) | The above, plus that the process actually starts, binds a port, and behaves correctly under process/network conditions | Slower; harder to control clock/randomness from the test |

Use in-process for the bulk of per-seam integration tests (fast, deterministic, still exercises
real framework wiring — e.g. Phoenix's `ConnTest`, Rack::Test, Supertest against an in-memory
listener). Reserve out-of-process for the small number of tests that specifically need to prove
the deployed artifact works — smoke tests after a container build, or tests of behavior that can
only manifest over a real socket (connection pooling exhaustion, TLS handshake failures).

## Failure Injection At Boundaries

Every integration seam should have at least one test proving graceful degradation under boundary
failure — most don't, because the happy path is what gets written first and nobody comes back.
Inject, at minimum:

- **Timeout**: the collaborator never responds within your configured deadline — assert the
  caller times out and surfaces a controlled error, not a hang.
- **Slow response**: response arrives just past a soft threshold — assert whatever
  circuit-breaker / retry-with-backoff policy you claim to have actually engages.
- **5xx / error response**: assert the caller doesn't misinterpret a `500` body as valid data,
  and that retry logic (if any) doesn't retry a non-idempotent call unsafely.
- **Connection reset / dropped socket**: assert the caller distinguishes "definitely failed"
  from "unknown outcome" where that distinction matters (e.g. before retrying a payment).
- **Partial response**: truncated body, malformed JSON, or a response cut off mid-stream —
  assert the parser fails closed rather than silently accepting a partial record.

WireMock, MSW, and Bypass all support fault injection (`WireMock.aResponse().withFault(...)`,
MSW's `res.networkError(...)`, or a Bypass handler that closes the connection) — reuse the same
stub infrastructure from the service-virtualization section above to inject these, rather than
building bespoke chaos harnesses per test.

## Decision Table

| Dependency type | Recommended approach | What you give up |
|---|---|---|
| Third-party API you don't control, no sandbox | Recorded stub (WireMock/MSW) + scheduled drift-replay job | Confidence the live API still matches; mitigated, not eliminated |
| Third-party API with a sandbox environment | Hit the real sandbox in a small, separate, non-blocking CI lane | CI speed and determinism for that lane |
| Sibling service you own, same org | Consumer-driven contract (Pact) + can-i-deploy gate | Nothing tested behaviorally beyond the contracted shape — pair with the sibling's own tests |
| Relational database | Testcontainers, real engine/version | Test speed (mitigated by container reuse/singleton) |
| Cache used as simple get/set | In-memory fake | Any cache-specific behavior (eviction policy, TTL edge cases) — test those separately against the real cache |
| Message broker | Real broker via testcontainers for ordering/delivery semantics; in-memory fake for pure handler-logic unit tests | Handler unit tests don't prove broker-level guarantees |
| Internal function/module boundary | No double at all — call it directly | Nothing; a boundary you own with no I/O doesn't need mocking, see `test-doubles-and-mocking.md` |
| Full deployed stack, user-facing journey | A handful of out-of-process E2E tests | Speed, determinism, ease of debugging — spend this budget carefully |

> For choosing the double itself once you know a boundary needs one, see
> [test-doubles-and-mocking.md](test-doubles-and-mocking.md).
> For where these tests sit in the overall layer budget, see
> [test-strategy-and-architecture.md](test-strategy-and-architecture.md).
> For running this tiered suite fast in CI (sharding, tiering, gating), see
> [ci-test-orchestration.md](ci-test-orchestration.md).
> For the specific case of adversarial/malicious input at a boundary, see
> [security-testing.md](security-testing.md).
