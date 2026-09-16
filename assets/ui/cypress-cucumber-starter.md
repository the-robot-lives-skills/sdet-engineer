# Cypress + Cucumber Starter (Itinerary-Backed)

The frontend wiring AROUND `itinerary-runtime` — config, directory layout, and step definitions.
The runtime itself (the graph, the planner, the executor, the Gherkin overlay) lives in
[itinerary-runtime/](itinerary-runtime/) and is not duplicated here; see
[itinerary-runtime/README.md](itinerary-runtime/README.md) for it, and
[../../references/ui/bdd-cucumber-layer.md](../../references/ui/bdd-cucumber-layer.md) for the
grammar rules the step definitions below follow.

`@badeball/cypress-cucumber-preprocessor` + `@bahmutov/cypress-esbuild-preprocessor` are already
the house standard — this is the same setup already live in ~14 frontends'
`cypress.config.ts` (e.g. `Portfolio/WebApps/Eval/codefre.sh/app/frontend/cypress.config.ts`),
extended here with the itinerary layer wired into `support/e2e.ts`.

## `cypress.config.ts`

```ts
import { defineConfig } from 'cypress';
import createBundler from '@bahmutov/cypress-esbuild-preprocessor';
import { addCucumberPreprocessorPlugin } from '@badeball/cypress-cucumber-preprocessor';
import { createEsbuildPlugin } from '@badeball/cypress-cucumber-preprocessor/esbuild';

export default defineConfig({
  e2e: {
    baseUrl: process.env.CYPRESS_BASE_URL ?? 'http://localhost:5173',
    supportFile: 'cypress/support/e2e.ts',
    specPattern: 'cypress/e2e/**/*.feature',
    testIsolation: true, // stays ON — cy.session + fixture seams make isolation cheap
    video: false,
    retries: { runMode: 1, openMode: 0 }, // 1 CI retry surfaces flake without hiding it
    env: {
      apiUrl: process.env.CYPRESS_API_URL ?? 'http://localhost:8000',
      testSupportKey: process.env.TEST_SUPPORT_KEY, // never hardcode; never set in prod
      runId: process.env.CI ? `ci-${process.env.CI_RUN_ID}` : undefined,
      // 'fast' per-PR default; nightly sets ITINERARY_MODE=full to walk every reducible edge
      ITINERARY_MODE: process.env.ITINERARY_MODE ?? 'fast',
    },
    async setupNodeEvents(on, config) {
      await addCucumberPreprocessorPlugin(on, config);
      on('file:preprocessor', createBundler({ plugins: [createEsbuildPlugin(config)] }));
      return config;
    },
  },
});
```

## `cypress/support/e2e.ts`

```ts
import './commands';
import './authentik'; // cy.loginViaAuthentik — AUTO-SYNCED, do not edit (see fixture-seams.md / itinerary-runtime README)
import './seams'; // cy.seed / cy.createAccount — see ../../../references/ui/fixture-seams.md
import '../itinerary/graph'; // side-effecting: registers every state()/edge()
import { validateGraph, registerModeParameter } from '../itinerary-runtime';
import { defineParameterType } from '@badeball/cypress-cucumber-preprocessor';

validateGraph(); // fail fast on a typo'd state/edge — before any spec runs
registerModeParameter(defineParameterType); // enables "…( {mode})" in step text

/**
 * Clear storage between tests by default — EXCEPT when the graph relies on
 * cy.session-cached Authentik logins (any 'auth'-shaped edge). The portfolio's
 * default beforeEach (see e.g. NoizuPromptLingo/frontend/cypress/support/e2e.ts)
 * clears cookies/localStorage every test, which fights cy.session and forces a
 * full IdP round-trip regardless of what the itinerary resolved. codefre.sh
 * carries the precedent for skipping the clear under AUTH_MODE=authentik
 * (WebApps/Eval/codefre.sh/app/frontend/cypress/support/e2e.ts) — mirrored here.
 */
beforeEach(() => {
  if (String(Cypress.env('AUTH_MODE') || '').toLowerCase() === 'authentik') return;
  cy.clearCookies();
  cy.clearLocalStorage();
});
```

## Directory Layout

```
cypress/
  e2e/
    features/
      checkout/
        saved-card.feature
        declined-card.feature
      account/
        signup.feature
  step_definitions/
    checkout.steps.ts
    account.steps.ts
    common.steps.ts
  itinerary/
    graph.ts            # states + edges for this app — NOT copy-synced, bespoke per app
  support/
    e2e.ts
    commands.ts
    authentik.ts         # AUTO-SYNCED from Portfolio/shared/cypress-authentik
    seams.ts              # cy.seed / cy.createAccount wrappers
  itinerary-runtime/      # vendored copy of assets/ui/itinerary-runtime/*.ts (or a workspace package)
```

## `cypress/itinerary/graph.ts` (worked storefront example)

Matches the fixture graph in `itinerary-runtime/resolve.test.ts`: `anon -> authed -> cart.filled ->
checkout.payment -> order.placed`.

```ts
// cypress/itinerary/graph.ts
import { state, edge, type Ctx } from '../itinerary-runtime';

state('anon', {
  entry: '/',
  assert: () => cy.getByCy('nav-account-link').should('not.exist'),
});

state('authed', {
  entry: '/account',
  assert: () =>
    cy.getByCy('nav-account-link').should('be.visible').shouldHaveCyValue(Cypress.env('SEEDED_EMAIL') ?? ''),
});

state('cart.filled', {
  entry: '/cart',
  assert: () => cy.getByCy('cart-item-count').should('be.visible'),
});

state('checkout.payment', {
  entry: '/checkout/payment',
  assert: () => cy.getByCy('checkout-total').should('be.visible'),
});

state('order.placed', {
  entry: '/orders/latest',
  assert: () => cy.getByCy('order-confirmation').should('be.visible'),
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

edge('authed', 'cart.filled', {
  name: 'fill-cart',
  ui: () => {
    cy.getByCy('product-card').first().click();
    cy.getByCy('add-to-cart').click();
  },
  fast: (ctx: Ctx) => cy.seed((ctx.scenario as string) ?? 'checkout-baseline'),
  cost: { fast: 250, ui: 9_000 },
});

edge('cart.filled', 'checkout.payment', {
  name: 'begin-checkout',
  ui: () => cy.getByCy('checkout-begin').click(),
  fast: () => cy.visit('/checkout/payment'),
});

edge('checkout.payment', 'order.placed', {
  name: 'pay',
  ui: () => {
    cy.getByCy('checkout-saved-card').click();
    cy.getByCy('checkout-submit').click();
  },
  fast: () => cy.request('POST', `${Cypress.env('apiUrl')}/orders/complete-latest`),
});
```

## Step Definitions — Routing Only

Steps translate a sentence into an itinerary call or a direct assertion. They must not hold
element references, must not branch on page state, and must not perform the subject when the
sentence is declarative (see "Surface 1: Declarative vs Imperative `Given`" in
`bdd-cucumber-layer.md`).

```ts
// cypress/step_definitions/checkout.steps.ts
import { Given, When, Then } from '@badeball/cypress-cucumber-preprocessor';
import { itinerary } from '../itinerary-runtime';
import type { Mode } from '../itinerary-runtime';

// Declarative — a claim about the world, fast-eligible. No {mode} needed; the
// scenario doesn't care how the cart got filled, only that it is filled.
Given('a returning shopper with a filled cart', () => {
  itinerary().as('shopper').reach('cart.filled').run();
});

// The {mode} parameter — an explicit imperative phrasing that names its own cost.
Given('a returning shopper who fills their cart( {mode})', (mode?: Mode) => {
  const trip = itinerary().as('shopper').reach('cart.filled');
  if (mode) trip.forceUi('fill-cart');
  trip.run();
});

// When steps route to the edge under test — never fast-forwarded (lintSteps()
// in itinerary-runtime/cucumber.ts errors if a When routes into the prologue).
When('they pay with a saved card', () => {
  cy.getByCy('checkout-saved-card').click();
  cy.getByCy('checkout-submit').click();
});

Then('the order confirmation shows the item total', () => {
  cy.getByCy('order-confirmation').should('be.visible');
  cy.getByCy('order-total').shouldHaveCyValue(Cypress.env('EXPECTED_TOTAL') ?? '');
});
```

```gherkin
# cypress/e2e/features/checkout/saved-card.feature
Feature: Checkout with a saved card

  Scenario: a returning shopper pays with a saved card
    Given a returning shopper with a filled cart
    When they pay with a saved card
    Then the order confirmation shows the item total

  @subject:checkout.payment
  Scenario: the checkout form rejects a declined card
    Given a returning shopper who fills their cart
    When they pay with a card the processor declines
    Then the checkout form shows a decline error
```

The second scenario's `@subject:checkout.payment` tag overrides grammar-inferred subject
detection so the payment edge — which the plain sentence structure would otherwise leave as
prologue — is forced to walk the UI even though nothing in the step text names it imperatively.
`parseTags()` reads this tag; see "Subject Inference Is a DEFAULT, Not a Rule" in
`bdd-cucumber-layer.md` for why the inference needs an override mechanism at all.

## Tag-Filtered npm Scripts

```json
{
  "scripts": {
    "cy:pr": "ITINERARY_MODE=fast cypress run --env tags='not @slow'",
    "cy:merge": "ITINERARY_MODE=fast cypress run",
    "cy:nightly": "ITINERARY_MODE=full cypress run --reporter mochawesome",
    "cy:nightly:irreducible-report": "ITINERARY_MODE=full cypress run --env REPORT_IRREDUCIBLE=1"
  }
}
```

`cy:nightly:irreducible-report` relies on `run.ts` already logging every irreducible hop via
`cy.log` and `plan.irreducible` in the `Cypress.log` `consoleProps` — point the CI log scraper at
that output rather than adding a second reporting mechanism.

## CI Matrix

| Gate | `ITINERARY_MODE` | What runs | Runtime budget | Irreducible-edge report |
|------|-------------------|-----------|------------------|----------------------------|
| PR | `fast` | Tagged smoke + component tests; itinerary prologues fast-forward everywhere they can | ≤ 10 min | not generated |
| Merge | `fast` | Full feature set, still fast-forwarding prologues | ≤ 20 min | not generated |
| Nightly | `full` | Every `.feature` file; every reducible edge is forced to `ui` unless a subject-floor edge already forced it | — | generated — lists every edge that ran `fast` anyway because it declares no `ui()` (`plan.irreducible`), so a graph that quietly grew an irreducible edge doesn't look like 100% UI coverage |

The nightly irreducible-edge report is the check against the failure mode "full mode that silently
skips hops it cannot walk is not full mode" (see `run.ts`'s `runPlan()` and the corresponding note
in `itinerary-layer.md` §7, "Keeping Fast Mode Honest"). Route it to the same place the
`ui-test-tracker.md` Journey Budget and Flake Log get reviewed, so an irreducible edge that could
be fixed doesn't sit unnoticed for months.
