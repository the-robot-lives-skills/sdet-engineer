# Jump to SUT — Sessions, Programmatic Login, Deep Links

Every second a spec spends *getting to* the thing under test is a second multiplied by every spec, every run. The pattern: seed → session → deep-link → test. Never re-earn state through the UI that some other spec already proved the UI can produce.

That pattern is three hops, hardcoded. Each of them — seed the world, mint the session, land on the route — is a move from one named state to the next, and each has two implementations: the one a user performs and the one an API performs. Read this file as the first edges of a route graph: `cy.seed` is the `fast()` of "anon → world-seeded", `cy.loginAs` is the `fast()` of "world-seeded → authed" (the login *form* is that edge's `ui()`), and the deep-link `cy.visit` is the `fast()` of the navigation hop the nav-menu click is the `ui()` of. `itinerary-layer.md` is this file generalized past three hops — same principle, same seams, routing instead of a fixed preamble.

## cy.session Semantics

| Aspect | Rule |
|--------|------|
| Cache scope | Per-spec-file by default; `cacheAcrossSpecs: true` extends to the whole run — set it **deliberately** (shared sessions mean shared token lifetime across specs) |
| Setup | ALWAYS programmatic (API login). The login *form* gets its own dedicated spec; every other spec uses the API |
| `validate` | **REQUIRED, always.** Stale restored sessions are the #1 silent flake: token expired or user deleted server-side, session restores "successfully," first authenticated request 401s, and the failure surfaces as an unrelated element-not-found three commands later |
| `testIsolation` | Stays **ON**. Isolation clears page/state between tests; `cy.session` exists precisely so isolation stays cheap. Turning isolation off to "keep login" reintroduces ordered-test coupling |

## Programmatic Login (DRF Token Pattern)

Target backend shape: `POST /api/auth/login/` returns `{ token }`; the app stores it in `localStorage` and sends `Authorization: Token <token>` on API calls.

```ts
// cypress/support/auth.ts
type Profile = 'returning-shopper' | 'new-shopper' | 'admin';

const tokens = new Map<string, string>(); // module cache so validate() can reach the token

Cypress.Commands.add('loginAs', (profile: Profile) => {
  cy.session(
    ['auth', profile],
    () => {
      // 1. account from the fixture seam (never a hardcoded shared user)
      cy.createAccount(profile).then(({ email, token }) => {
        tokens.set(profile, token);
        // 2. bind the token to the app origin — localStorage is per-origin,
        //    so one visit is needed for the session snapshot to capture it
        cy.visit('/', {
          onBeforeLoad(win) {
            win.localStorage.setItem('authToken', token);
          },
        });
      });
    },
    {
      cacheAcrossSpecs: true, // deliberate: profile accounts are run-scoped, safe to share
      validate() {
        // cheap server-side truth check — catches expired/revoked tokens on restore
        cy.request({
          url: `${Cypress.env('apiUrl')}/api/users/me/`,
          headers: { Authorization: `Token ${tokens.get(profile)}` },
          failOnStatusCode: false,
        })
          .its('status')
          .should('eq', 200);
      },
    },
  );
});
```

Notes:
- `validate` failing causes Cypress to **re-run setup** — self-healing instead of silent flake.
- The token cache is module-level because `validate` runs on a blank page where the app's `localStorage` isn't yet readable; keep it keyed by profile, never a single global.
- If the app reads the token at boot only, deep-link visits after `loginAs` are already authenticated; if it reads per-request, nothing more is needed.

## The Timing Math

Form login click-through (visit `/login`, type email, type password, submit, wait for redirect, wait for hydration): **~12s** per test on a typical CI runner.

| Suite | Form login | `cy.session` + API |
|-------|-----------|--------------------|
| 1 test | ~12s | ~1.5s (first), ~0.3s (restore) |
| 80 authenticated tests | ~16 min of pure login | ~1.5s × profiles + 80 × 0.3s ≈ **30s** |

That is minutes of CI per run and — more importantly — 80 chances for the login UI to flake removed from specs that aren't about login.

This table is the whole argument for the itinerary layer, applied to one hop. Login is simply the hop with the best ratio — it is on every authenticated spec's prologue and it is almost never the subject. The same arithmetic runs on every other setup hop the suite walks through the UI: a hop costing *t* seconds, appearing in *n* specs' prologues, with a seam implementation costing *t′*, saves `n × (t − t′)` — and removes *n* chances to flake on a screen the spec was not about. Rank prologue hops by that product and the graph pays for itself from the top down.

## Deep-Link Entry

Specs enter at the closest routable URL to the behavior under test:

```ts
cy.seed('checkout-baseline');
cy.loginAs('returning-shopper');
cy.visit('/checkout');          // NOT: visit home → click nav → click cart → click checkout
```

Navigation *to* checkout is one spec's subject; for every other spec it's overhead. Requirements: routes are deep-linkable (fix the app if not — that's a product bug too) and the seed puts the world in a state where the deep link is valid (cart already populated).

## Account-Setup Hook Composition

Compose the standard preamble once:

```ts
// cypress/support/hooks.ts
export function withWorld(scenario: string, profile: Profile, path: string) {
  beforeEach(() => {
    cy.seed(scenario);
    cy.loginAs(profile);
    cy.visit(path);
    cy.get('[data-cy-flag-hydrated="true"]', { timeout: 10_000 }); // SSR guard, see network-and-antiflake.md
  });
}
```

```ts
describe('checkout', () => {
  withWorld('checkout-baseline', 'returning-shopper', '/checkout');
  it('pays with a saved card', () => { /* pure flow, zero preamble */ });
});
```

`withWorld` is a route with the routing removed: three hops, in a fixed order, always fast. `.run()` subsumes it — same three calls, resolved from a graph, with the mode of each hop decided per run instead of frozen at authoring time.

**`withWorld` alone still suffices, and often should.** A suite whose prologue has exactly one shape does not need a graph to search a single path; a graph there is a lookup table with a Dijkstra in front of it. Stay on `withWorld` while all of the following hold, and the moment two of them break, read `itinerary-layer.md`:

| Stay with `withWorld` while... | Reach for an itinerary when... |
|-------------------------------|-------------------------------|
| One prologue shape (seed → login → visit) covers every spec | Prologues have branched: some specs need a filled cart, some a placed order, some three years of billing history |
| Preconditions compose by *parameter* (`profile`, `path`) | Preconditions compose by *sequence* — you have started calling one `withWorld` variant from another |
| No spec's subject is a hop another spec fast-forwards | The same hop is the subject of one spec and pure overhead in thirty |
| Nobody has asked to run the suite "the slow way" end to end | You want a nightly run that walks the prologue through the UI, on the same specs |

> For the state graph, the per-edge `ui()`/`fast()` pair, and how a subject interval pins hops to `ui`, see [itinerary-layer.md](itinerary-layer.md).

## OAuth Stance (Google et al.)

**Never automate the provider's UI.** It's not your code, it bot-detects, it A/B tests, and it will ban your CI IPs. Policy:

1. **All authenticated specs** use the programmatic token path above — the app doesn't care how the token was minted.
2. **At most one stubbed OAuth smoke test**: `cy.intercept` the app's own `/api/auth/google/` callback exchange, click the app-side "Sign in with Google" button, assert the app handles the stubbed success/failure payloads correctly. This tests *your* integration seam, which is the only part you own.
3. Real-provider verification is a manual/monitored concern (staging canary), not a per-PR spec.

## The Same Principle in Playwright

`storageState` is the session-reuse analogue of `cy.session`: capture cookies/localStorage once
after a programmatic login, then reuse it across tests instead of logging in each time.

```ts
// global-setup.ts — runs once, writes the storage state to disk
const context = await browser.newContext();
const token = await loginViaApi(profile);
await context.addInitScript((t) => localStorage.setItem('authToken', t), token);
await context.storageState({ path: `.auth/${profile}.json` });
```

```ts
// playwright.config.ts / per-project
use: { storageState: '.auth/returning-shopper.json' },
```

Playwright does **not** ship a built-in equivalent of `cy.session`'s `validate` callback —
`storageState` is loaded blind at context creation. The staleness risk is identical (an expired
or revoked token restores "successfully" and the first authenticated request fails later), so
the validation has to be added explicitly: a `test.beforeEach` (or a fixture) that hits a cheap
authenticated endpoint and re-runs `global-setup` for that profile on failure. Skipping this is
the single most common source of Playwright suites that "randomly" fail mid-run on token expiry —
the same failure mode this file's `validate()` callback exists to prevent.

For the login-time economics table above, the numbers hold: `storageState` reuse is a file read,
not a request, so it's faster than even `cy.session`'s cache-restore path — but only as reliable
as the validation you bolt on.
