# itinerary-runtime

A small TypeScript library that turns "get to the state this test is about" into a resolved,
logged plan instead of a hand-copied `beforeEach`. It backs the itinerary layer described in
[itinerary-layer.md](../../../references/ui/itinerary-layer.md) and the Gherkin overlay in
[bdd-cucumber-layer.md](../../../references/ui/bdd-cucumber-layer.md) — read those for the design
rationale; this file documents the library as a unit: what ships, how to wire it into a frontend,
and how to run its own tests.

**Prerequisite: the fixture seam must exist first.** Every `fast()` edge implementation is a call
into a gated backend seam (`cy.seed`, `cy.createAccount` — see
[fixture-seams.md](../../../references/ui/fixture-seams.md)). Without a seam there is nothing for
`fast()` to call, so there is no way to fast-forward the prologue, and the itinerary collapses to
"every edge is irreducible" — a graph that is technically valid but buys nothing over a plain
`beforeEach`. Stand up the seam before writing a single `edge()`.

## The two rules it encodes

1. **Search the prologue, declare the subject.** Hops before the thing under test are fixture
   setup — their implementation is interchangeable so long as the end state is correct, so the
   planner is free to route through them however is cheapest. Hops inside the subject ARE the
   system under test, so the path through them is declared with `.subject()`, never searched.
2. **The floor cannot be lowered.** Every edge inside the subject interval resolves to `ui`,
   unconditionally. Overrides (`.forceFast()`, tags, `ITINERARY_MODE`) only ever raise a hop from
   `fast` to `ui`; none of them can lower a subject hop back down. This is why every override is
   safe by construction — see `resolve.test.ts`'s "cannot be lowered by any override" case.

## File-by-file

| File | Role |
|------|------|
| `types.ts` | Shared types: `StateName`, `EdgeName`, `Mode` (`'fast' \| 'ui'`), `ModeReason`, `Ctx`, `Thunk<T>`, `EdgeSpec`, `StateSpec`, `isIrreducible()`. No behavior — just the vocabulary everything else shares. |
| `graph.ts` | The state graph registry: `state()`, `edge()`, `createGraph()`/`defaultGraph`, `validateGraph()`, `resetGraph()`. Declaration is data — nothing here imports Cypress, touches the DOM, or enqueues a command. |
| `resolve.ts` | The pure planner: `planRoute()` (Dijkstra by advisory cost), `subjectMembership()`, `resolveMode()` (the lattice + floor), `resolvePlan()`, `describePlan()`. **Deliberately Cypress-free** — this is where a wrong route or a leaky floor would actually bite, so it is a plain-data module with a table-driven unit-test suite (`resolve.test.ts`) instead of something only provable inside a live Cypress run. |
| `resolve.test.ts` | The planner's own tests — Vitest (Jest-compatible as-is). 17/17 passing as of this writing: the subject floor, override precedence, capability-trumps-preference, deterministic routing, and `subjectMembership`. Run these whenever you touch `resolve.ts`; a graph library that asks teams to trust their tests should trust its own. |
| `run.ts` | The executor — the ONLY file that enqueues Cypress commands. Logs one `Cypress.log` per hop (edge, resolved mode, reason) plus a route summary, reports irreducible hops instead of silently skipping them, and runs each state's `assert()` after a fast arrival and at the terminal state. |
| `builder.ts` | The fluent surface: `itinerary()` / `Itinerary`. `.as()`, `.with()`, `.set()` take a `Thunk<T>` (literal or `(ctx) => T`) — never a value captured off a stale `.then()` binding. `.reach()`, `.through()`, `.subject()`, `.forceUi()`/`.forceFast()`. Every method returns a new plan description; **nothing is enqueued until `.run()`**. `.plan(ctx)` resolves without executing — that's what the unit tests and a linter would use. |
| `cucumber.ts` | The Gherkin overlay: `registerModeParameter()` for the `{mode}` step parameter, `parseTags()` for `@mode:*` / `@ui:*` / `@fast:*` / `@subject:*`, `inferSubject()` (a DEFAULT, never a rule), and `lintSteps()` with its two hard-error lints (`given-without-fast`, `when-in-prologue`). See [bdd-cucumber-layer.md](../../../references/ui/bdd-cucumber-layer.md) for the grammar this backs. |
| `index.ts` | Public surface — re-exports everything above. Import from here in application code; import from the individual modules only inside this package's own tests. |

## Installing into a frontend

1. Copy `assets/ui/itinerary-runtime/*.ts` into the frontend, e.g. `cypress/itinerary-runtime/` or
   as a workspace package if the monorepo already has one for shared Cypress code. This directory
   is Cucumber-standard fleet-wide (`@badeball/cypress-cucumber-preprocessor` +
   `@bahmutov/cypress-esbuild-preprocessor`, already in ~14 frontends' `cypress.config.ts`), so the
   overlay in `cucumber.ts` is not a speculative add-on — it targets tooling already in place.
2. Declare the graph in `cypress/itinerary/graph.ts`:

   ```ts
   // cypress/itinerary/graph.ts
   import { state, edge, type Ctx } from '../itinerary-runtime';

   state('anon', {
     entry: '/',
     assert: () => cy.getByCy('nav-account-link').should('not.exist'),
   });
   state('authed', {
     entry: '/account',
     assert: () => cy.getByCy('nav-account-link').should('be.visible'),
   });

   edge('anon', 'authed', {
     name: 'auth',
     ui: (ctx: Ctx) => cy.loginViaAuthentik({ username: ctx.profile as string }),
     fast: (ctx: Ctx) =>
       cy.createAccount((ctx.profile as string) ?? 'shopper').then((session) => {
         window.localStorage.setItem('access_token', session.token as string);
       }),
     cost: { fast: 300, ui: 12_000 },
   });
   ```

   Every edge needs at least one of `ui()`/`fast()` (`graph.ts` throws at declaration time
   otherwise), and every state needs an `assert()` (`validateGraph()` throws otherwise — see
   "Keeping fast mode honest" in `itinerary-layer.md`).

3. Wire validation and the `{mode}` step parameter into `cypress/support/e2e.ts`:

   ```ts
   // cypress/support/e2e.ts
   import './commands';
   import './authentik';
   import '../itinerary/graph';                       // side-effecting: registers states/edges
   import { validateGraph } from '../itinerary-runtime';
   import { registerModeParameter } from '../itinerary-runtime';
   import { defineParameterType } from '@badeball/cypress-cucumber-preprocessor';

   validateGraph();                                     // fail fast on a typo'd state/edge
   registerModeParameter(defineParameterType);           // enables "…( {mode})" in step text
   ```

4. Use it from a spec or a step definition:

   ```ts
   import { itinerary } from '../itinerary-runtime';

   it('shows the saved-card option at checkout', () => {
     itinerary().as('shopper').reach('cart.filled').run();
     cy.getByCy('checkout-saved-card').should('be.visible');
   });
   ```

## The `ITINERARY_MODE` env var

Read by `builder.ts`'s `envMode()` from `Cypress.env('ITINERARY_MODE')`. `'fast'` sets the
env-default mode to `fast`; `'ui'` or `'full'` sets it to `'ui'` — the runtime accepts `'full'` as
a synonym so `ITINERARY_MODE=full` (the nightly-run convention, see
`itinerary-graph-template.md`'s coverage section) reads naturally at the CI-variable level while
the internal `Mode` type stays the two-value `'fast' | 'ui'` lattice. It is the lowest-precedence
override — call-site (`.forceUi()`/`.forceFast()` or a `{mode}` step phrase), edge tags
(`@ui:<edge>`/`@fast:<edge>`), scenario tags (`@mode:full`/`@mode:fast`), and feature tags all beat
it. It never touches the subject floor.

## Running the unit tests

`resolve.ts` is Cypress-free specifically so it can be tested with a plain runner. From the
frontend (or wherever the runtime lives):

```bash
npx vitest run cypress/itinerary-runtime/resolve.test.ts
```

Jest works unmodified — the file imports only `describe`/`it`/`expect` from `vitest`, which is
API-compatible with Jest's globals; swap the import if the project standardizes on Jest instead.
There is no Cypress binary, browser, or dev server in this loop — that is the entire point of
keeping `resolve.ts` free of `/// <reference types="cypress" />`.

## The `beforeEach` clear vs. `cy.session` gotcha

The portfolio-standard support file clears storage between tests by default:

```ts
// e.g. Portfolio/Apps/AI/NoizuPromptLingo/frontend/cypress/support/e2e.ts
beforeEach(() => {
  cy.clearCookies();
  cy.clearLocalStorage();
});
```

This actively fights `cy.session`-cached Authentik logins, which is exactly what `auth`-shaped
`fast()` and `ui()` edges rely on (`cy.loginViaAuthentik` caches its session under
`authentik-<username>-<baseUrl>` in
`Portfolio/shared/cypress-authentik/src/authentik.support.ts`, restored via `cy.session`'s
`validate()` callback). Clearing cookies/localStorage every test forces a full IdP round-trip on
every single spec regardless of what the itinerary resolved, which turns a "fast" `auth` edge into
the slowest possible one and defeats the reason to have graded modes at all.

`codefre.sh` already carries the fix as precedent
(`Portfolio/WebApps/Eval/codefre.sh/app/frontend/cypress/support/e2e.ts`): it skips the clear when
`AUTH_MODE=authentik`. Do the same in any frontend that installs this runtime and uses
Authentik-backed edges — either skip the clear under the same `AUTH_MODE` condition, or gate it off
whenever the graph declares an `auth`-named edge, whichever the frontend's existing support file
already keys off of. Don't silently drop the clear for every test — it is still correct for
non-session-cached flows; scope the skip to the sessions this runtime actually caches.

## If this were promoted to a shared package

`Portfolio/shared/cypress-authentik/` is the existing precedent for portfolio-wide Cypress code
that individual frontends cannot simply `npm install` from a private registry: the source of truth
lives at `Portfolio/shared/cypress-authentik/src/authentik.support.ts`, and
`scripts/sync-support.sh` copies it into every frontend listed in `fixtures/sites.json` as
`<frontendRoot>/cypress/support/authentik.ts`, stamped with an "AUTO-SYNCED … do not edit by hand"
header. If `itinerary-runtime` ever outgrows copy-per-frontend, it should follow the identical
shape: a `Portfolio/shared/cypress-itinerary/src/*.ts` source of truth, a `fixtures/sites.json`-style
registry of which frontends have adopted it (adoption is graph-shaped, not universal — a frontend's
`graph.ts` is bespoke even when the runtime under it is shared), and a sync script that stamps the
same "do not edit — re-run the sync script" header into each frontend's copy. The one part that
would NOT copy-sync is `cypress/itinerary/graph.ts` itself — that file is inherently per-app (it
encodes that app's states and edges) and stays hand-written in each frontend, same as each
frontend's own step definitions today.
