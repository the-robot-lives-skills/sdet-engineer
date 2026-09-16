# Fixture Seams — Tests Own Their Data

A fixture seam is a deliberate, gated backend surface that lets tests create accounts, seed entities, and reset state deterministically. Without seams, e2e tests share mutable state and every run inherits the wreckage of the last — the root cause of most "works locally, flaky on CI" suites.

## The Three Canonical Seams

| Seam | Purpose | Shape |
|------|---------|-------|
| `create-account` | Mint a user (with role/flags) + auth token in one call | POST, returns `{ user, token }` |
| `seed-entities` | Materialize a named scenario ("checkout-baseline") or explicit entity payload | POST, returns created ids/slugs |
| `reset-state` | Return the world owned by this test run to a known baseline | POST, scoped by run/namespace |

Delivery mechanisms — pick per backend:
- **Gated HTTP endpoints** (shown below) — works for any test runner, agents included
- **`cy.task`** calling backend management commands — when HTTP exposure is unacceptable even gated

## Gating Rules (Non-Negotiable)

1. **Env flag**: the seam app/router is only mounted when `TEST_SUPPORT_ENABLED=1`. Not a runtime check inside a always-mounted view — the routes must not exist otherwise.
2. **Shared secret**: every request carries `X-Test-Support-Key`; compared in constant time against `TEST_SUPPORT_KEY`.
3. **NEVER in prod.** Deployment config for production must not define either variable; a startup assertion refuses to boot if `TEST_SUPPORT_ENABLED=1` while `ENVIRONMENT=production`.
4. **Idempotency keys**: seed calls accept `Idempotency-Key`; replaying a seed (retried spec, agent re-run) returns the original result instead of duplicating data.

## Cleanup Ownership

**Seed-owned, not teardown-owned.** Each seed call tags what it creates (run id / namespace); the *next* run's `reset-state` (or `seed`'s implicit reset) clears the previous residue. `after()`/`afterEach()` hooks are best-effort courtesy only — they don't run when a test crashes mid-flow, the browser dies, or CI kills the job. A suite whose correctness depends on `after()` is a suite that fails after any failure.

```
correct:   before/seed guarantees clean state  →  test  →  (after: optional tidy)
incorrect: test  →  after MUST clean or the next run breaks
```

## Stub-vs-Live Policy

| Tier | Network | Data source |
|------|---------|-------------|
| Component tests | Everything stubbed with `cy.intercept` | Inline fixtures |
| E2e happy paths | Live backend | Fixture seams (`cy.seed`) |
| E2e error/edge paths | Live baseline + `cy.intercept` for the failing call | Seams + stubs |
| Prod/staging smoke | Live | Real data, read-mostly — seams are never enabled here |

With an itinerary layer in play, the same table gains a column for which prologue hops may be fast-forwarded:

| Tier | Itinerary mode |
|------|----------------|
| Component tests | N/A — no prologue to travel; the mount *is* the state |
| E2e happy paths | Prologue `fast`, subject interval `ui` — the default |
| E2e error/edge paths | Same, plus `.forceUi()` on any hop whose *own* failure the spec is about |
| Prod/staging smoke | `ui` throughout — seams are not enabled, so no edge has a usable `fast()` |
| Nightly full matrix | `ITINERARY_MODE=full` — walk the prologue too, to prove the UI can still produce what the seams assert |

Contract testing (Pact or schema-diff between the frontend's stub fixtures and the real API) is the disciplined way to keep component-tier stubs honest — worth adopting once the tiers above are stable; deferred here.

## Worked Example: Django `test_support` App

```python
# test_support/apps.py — only installed when gated
# settings.py:
#   if env.bool("TEST_SUPPORT_ENABLED", False):
#       assert env("ENVIRONMENT") != "production", "test_support must never ship to prod"
#       INSTALLED_APPS += ["test_support"]

# test_support/views.py
import secrets
from django.conf import settings
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.authtoken.models import Token

def _gate(request):
    key = request.headers.get("X-Test-Support-Key", "")
    if not secrets.compare_digest(key, settings.TEST_SUPPORT_KEY):
        from rest_framework.exceptions import PermissionDenied
        raise PermissionDenied("bad test-support key")

@api_view(["POST"])
@permission_classes([AllowAny])
def create_account(request):
    _gate(request)
    profile = request.data.get("profile", "shopper")
    user = build_user(profile=profile, namespace=request.data["run_id"])
    token, _ = Token.objects.get_or_create(user=user)
    return Response({"email": user.email, "token": token.key}, status=201)

@api_view(["POST"])
@permission_classes([AllowAny])
def seed_entities(request):
    _gate(request)
    idem = request.headers.get("Idempotency-Key")
    if idem and (prior := SeedReceipt.objects.filter(key=idem).first()):
        return Response(prior.result, status=200)
    result = run_scenario(request.data["scenario"], namespace=request.data["run_id"])
    if idem:
        SeedReceipt.objects.create(key=idem, result=result)
    return Response(result, status=201)

@api_view(["POST"])
@permission_classes([AllowAny])
def reset_state(request):
    _gate(request)
    purge_namespace(request.data["run_id"])   # deletes only entities tagged with this run
    return Response({"reset": True})
```

```python
# test_support/urls.py — mounted under /__test__/ only when the app is installed
urlpatterns = [
    path("__test__/accounts/", views.create_account),
    path("__test__/seed/", views.seed_entities),
    path("__test__/reset/", views.reset_state),
]
```

## Cypress `seed()` Wrapper

```ts
// cypress/support/seams.ts
const RUN_ID = Cypress.env('runId') ?? `local-${Cypress.spec.name}`;

function seam(path: string, body: object, idem?: string) {
  return cy.request({
    method: 'POST',
    url: `${Cypress.env('apiUrl')}/__test__/${path}/`,
    headers: {
      'X-Test-Support-Key': Cypress.env('testSupportKey'),
      ...(idem && { 'Idempotency-Key': idem }),
    },
    body: { ...body, run_id: RUN_ID },
  });
}

Cypress.Commands.add('seed', (scenario: string) => {
  seam('reset', {});                                  // seed-owned cleanup: reset FIRST
  return seam('seed', { scenario }, `${RUN_ID}:${scenario}`).its('body');
});

Cypress.Commands.add('createAccount', (profile: string = 'shopper') =>
  seam('accounts', { profile }).its('body'),          // → { email, token }
);
```

```ts
// spec usage
beforeEach(() => {
  cy.seed('checkout-baseline').as('world');   // deterministic state, every run
});
```

The same seams serve agent exploration runs (`agentic-exploration.md`) — agents and specs share one seeding vocabulary, so what an agent explored is exactly what a spec will see.

## Seams as Fast Edges

The itinerary layer's `fast()` implementations go through **these seams and nothing else**. Not a direct DB write, not an ORM call from a `cy.task`, not a management command that bypasses the service layer.

The reason is not purity. A `fast()` that writes rows directly is a second provisioning path for the same entities, and nobody maintains it: the product adds a required field, a derived counter, an outbox row, an audit entry — the seam gets them because it goes through the same code the app does, and the direct write silently does not. The suite then asserts against a world production could never produce, and the failure lands months later on a spec that never touched the drifted field. Everything in **Gating Rules** applies unchanged: an edge's `fast()` inherits the env flag, the shared secret, and the prod refusal, because it *is* a seam call.

Two properties of the seams above are load-bearing for edges specifically:

| Seam property | What the itinerary layer needs it for |
|---------------|--------------------------------------|
| `Idempotency-Key` on seed calls (gating rule 4) | An edge may be replayed — a retried spec re-runs the whole prologue, and a route may visit a state two specs share. Replay must return the original result, not a second cart |
| Run-id namespacing + reset-first | Routes are searched, so two specs may reach the same state by different paths; both must land in *this* run's world, not each other's |
| Seams return created ids (`{ user, token }`, `{ ids }`) | An edge's `fast()` hands the receipt back so the arrival invariant and the spec assert against the app's own read surface, not against the payload the test sent |

**Prerequisite, and it is not small.** `cy.task` is not used anywhere in the portfolio's Cypress suites — every existing seam-shaped call is browser-side (`cy.request`). So the Node-side seam is net-new work wherever HTTP exposure is unacceptable, and *some* seam — gated HTTP or `cy.task` — is the hard prerequisite for the itinerary layer to do anything at all: without a `fast()` there is nothing to fast-forward to, and every edge resolves to `ui` by the no-`fast()`-impl rule. Build the seams first; the graph is worthless before them.

> For what `fast()` and `ui()` look like on a declared edge, see [itinerary-layer.md](itinerary-layer.md).
