# Worked Example — Storefront Checkout Through the Full Stack

One flow, every layer: attribute audit → annotation → command layer → steps/regions → seeded session spec. The app is a React 18 + Vite SSR storefront with a DRF backend (`Authorization: Token` auth).

## 1. Audit Finding

Agent audit (per `agentic-exploration.md`) on `/checkout`:

```markdown
| Route     | Interactive w/ data-cy | Regions scoped | Score |
|-----------|-----------------------|----------------|-------|
| /checkout | 6/11 (55%)            | 0/2            | 41%   |

Ranked gaps:
1. shipping form: line1/city/zip inputs + continue button unannotated  — HIGH
2. no data-cy-scope on shipping-form / payment regions                 — MED
3. saved-card tile missing data-cy-id (uses card last4 in text only)   — MED
```

## 2. Annotation (gap PR — attributes only)

```tsx
// src/pages/checkout/ShippingForm.tsx
import { cyAttrs } from '@/utils/cypress';

export function ShippingForm({ onContinue }: Props) {
  return (
    <section {...cyAttrs({ cy: 'shipping-form', cyScope: 'checkout' })}>
      <input {...cyAttrs({ cy: 'address-line1' })} {...register('line1')} />
      <input {...cyAttrs({ cy: 'address-city' })} {...register('city')} />
      <input {...cyAttrs({ cy: 'address-zip' })} {...register('zip')} />
      <button {...cyAttrs({ cy: 'shipping-continue' })} type="submit">Continue</button>
    </section>
  );
}

// src/pages/checkout/PaymentStep.tsx
{cards.map((card) => (
  <button key={card.id} {...cyAttrs({ cy: 'saved-card', cyId: card.id })}>
    •••• {card.last4}
  </button>
))}
<span {...cyAttrs({ cy: 'order-total', cyValue: totalCents })}>{formatPrice(totalCents)}</span>
<button {...cyAttrs({ cy: 'place-order' })}>Place order</button>
```

Zero behavior change; reviewed and merged same day, independent of any spec work.

## 3. Command Layer (already in place)

From `command-layer.md` / [cypress-commands-starter.md](../../assets/ui/cypress-commands-starter.md): `getByCy`, `getByCyId`, `withinScope`, `shouldHaveCyValue`, `shouldHaveCyFlag` — shared by component and e2e support files. Nothing flow-specific is added here; the vocabulary is generic on purpose.

## 4. Seeding + Session Preamble

Backend scenario (in the gated `test_support` app, see `fixture-seams.md`):

```python
# test_support/scenarios.py
def checkout_baseline(namespace: str) -> dict:
    catalog = ensure_products(namespace, slugs=["camp-stove", "anodized-camp-mug"])
    return {"products": [p.slug for p in catalog]}
```

Note the seed does NOT create the user or the saved card — `create-account` with profile `returning-shopper` does (a returning shopper *is* a user with an address and a saved card). Seams stay orthogonal: scenarios own catalog/world state; profiles own account state.

## 5. Regions and Steps

```ts
// cypress/regions/cart-drawer.ts — see step-libraries.md for the full listing
export const cartDrawer = {
  open() {
    cy.getByCy('cart-toggle').click();
    cy.getByCy('cart-drawer').shouldHaveCyFlag('open');
  },
  line: (sku: string) => cy.getByCyId('cart-line', sku),
  subtotal: () => cy.getByCy('cart-subtotal'),
};
```

```ts
// cypress/steps/checkout.ts
import { cartDrawer } from '../regions/cart-drawer';

export function addToCart(sku: string) {
  cy.intercept('POST', '/api/cart/lines/').as('addLine');
  cy.getByCyId('product-card', sku).within(() => cy.getByCy('add-to-cart').click());
  cy.wait('@addLine').its('response.statusCode').should('eq', 201);
}

export function beginCheckout() {
  cartDrawer.open();
  cy.getByCy('begin-checkout').click();
  cy.location('pathname').should('eq', '/checkout');
}

export function fillShipping(a: { line1: string; city: string; zip: string }) {
  cy.withinScope('shipping-form', () => {
    cy.getByCy('address-line1').clear().type(a.line1);
    cy.getByCy('address-city').clear().type(a.city);
    cy.getByCy('address-zip').clear().type(a.zip);
    cy.getByCy('shipping-continue').click();
  });
}

export function payWithSavedCard(cardId: string) {
  cy.intercept('POST', '/api/orders/').as('placeOrder');
  cy.getByCyId('saved-card', cardId).click();
  cy.getByCy('place-order').click();
  cy.wait('@placeOrder').its('response.statusCode').should('eq', 201);
}
```

## 6. The Spec

```ts
// cypress/e2e/checkout.cy.ts
import { addToCart, beginCheckout, fillShipping, payWithSavedCard } from '../steps/checkout';
import { cartDrawer } from '../regions/cart-drawer';

describe('checkout', () => {
  beforeEach(() => {
    cy.seed('checkout-baseline');
    cy.loginAs('returning-shopper');            // cy.session: API token → localStorage, validated
    cy.visitHydrated('/products/camping');       // SSR guard: waits data-cy-flag-hydrated
  });

  it('returning shopper pays with a saved card', function () {
    addToCart('camp-stove');
    addToCart('anodized-camp-mug');

    cartDrawer.open();
    cartDrawer.subtotal().shouldHaveCyValue(7900).and('contain', '$79.00'); // machine + human

    beginCheckout();
    fillShipping({ line1: '1 Main St', city: 'Boston', zip: '02110' });

    payWithSavedCard('card-primary'); // profile seam creates the card with this deterministic id

    // terminal state: one user-visible assertion, then checkpoints
    cy.getByCy('order-confirmation')
      .should('be.visible')
      .and('contain', 'Thanks for your order');
    cy.getByCy('order-number').should(($el) => {
      expect($el.attr('data-cy-value')).to.match(/^ORD-\d+$/);
    });
    cy.injectAxe();
    cy.checkA11y('[data-cy="order-confirmation"]');
    cy.getByCy('order-confirmation').screenshot('checkout-confirmation');
  });

  it('shows a payment failure without losing the cart', () => {
    addToCart('camp-stove');
    beginCheckout();
    fillShipping({ line1: '1 Main St', city: 'Boston', zip: '02110' });

    // edge tier: live baseline + stubbed failure (never seed a "broken" backend)
    cy.intercept('POST', '/api/orders/', {
      statusCode: 402,
      body: { detail: 'card_declined' },
    }).as('placeOrder');

    cy.getByCy('place-order').click();
    cy.wait('@placeOrder');

    cy.getByCy('payment-error').should('be.visible').and('contain', 'declined');
    cy.getByCy('cart-count').shouldHaveCyValue(1);   // cart survived the failure
  });
});
```

## What Each Layer Bought

| Change later | Diff required |
|--------------|---------------|
| Cart drawer becomes a `/cart` page | `cartDrawer.open()` only |
| antd → different component lib | Nothing (roles survive; classes were never referenced) |
| Copy/i18n overhaul | Only the two deliberate user-visible assertions — re-point to the new copy |
| Checkout API returns new shape | `payWithSavedCard` + the seed scenario |
| Login form redesign | Nothing (login is programmatic; the form has its own dedicated spec) |

The spec reads as the product manager would narrate the flow — that's the acceptance test for the architecture itself.

---

# Act Two — The Same Flow as an Itinerary

By the time the storefront suite had eleven specs, nine of them opened with the same four lines: seed, log in, add two products, open the drawer. Each one paid ~38s to reach a state none of them were testing. Act two replaces that prologue with a declared graph (see [itinerary-layer.md](itinerary-layer.md)) and re-tells the checkout scenario in Gherkin ([bdd-cucumber-layer.md](bdd-cucumber-layer.md)). Nothing below replaces the steps and regions above — the graph *calls* them.

## 7. The Graph

Two new seam scenarios were added to `test_support` first (`cart_filled`, `checkout_draft`); without them the `fast()` bodies here could not exist. Note also that `signIn` — a real walk of the login form — had to be written for the first time: until now login was only ever programmatic, so the UI path had no step.

```ts
// cypress/itinerary/graph.ts
import { state, edge, validateGraph } from '../support/itinerary';
import { addToCart, beginCheckout, fillShipping, payWithSavedCard } from '../steps/checkout';
import { signIn } from '../steps/auth';
import { cartDrawer } from '../regions/cart-drawer';

const SHIPPING = { line1: '1 Main St', city: 'Boston', zip: '02110' };

state('anon', {
  entry: '/',
  assert: () => cy.getByCy('sign-in').should('be.visible'),
});

state('authed', {
  entry: '/products/camping',
  assert: () => cy.getByCy('account-menu').should('be.visible'),
});

state('cart.filled', {
  entry: '/products/camping',
  assert: () => cy.getByCy('cart-count').shouldHaveCyValue(2),
});

state('checkout.payment', {
  entry: '/checkout/payment',
  assert: () => cy.getByCy('order-total').shouldHaveCyValue(7900),
});

state('order.placed', {
  assert: () => cy.getByCy('order-confirmation').should('be.visible'),
});

edge('anon', 'authed', {
  name: 'auth',
  ui: (ctx) => signIn(ctx.profile as string),
  fast: (ctx) => cy.loginAs(ctx.profile as string),
  cost: { ui: 9000, fast: 400 },
});

edge('authed', 'cart.filled', {
  name: 'fill-cart',
  ui: () => {
    addToCart('camp-stove');
    addToCart('anodized-camp-mug');
    cartDrawer.open();
  },
  fast: (ctx) => cy.seed('cart-filled', { profile: ctx.profile }),
  cost: { ui: 11000, fast: 500 },
});

edge('cart.filled', 'checkout.payment', {
  name: 'checkout-shipping',
  ui: () => {
    beginCheckout();
    fillShipping(SHIPPING);
  },
  fast: (ctx) => cy.seed('checkout-draft', { profile: ctx.profile, shipping: SHIPPING }),
  cost: { ui: 14000, fast: 600 },
});

// No fast(): no seam mints a placed order, and inventing one would fabricate the
// single outcome the suite exists to prove. This hop always walks the UI.
edge('checkout.payment', 'order.placed', {
  name: 'place-order',
  ui: () => payWithSavedCard('card-primary'),
});

validateGraph();
```

Read the arrival invariants against the seam that feeds them. `cart.filled` asserts `data-cy-value` on the header's cart count — the app's own render of its own cart — not the row list the `cart_filled` scenario returned. A fast arrival that seeded two lines the storefront does not count still fails here, which is the entire point; asserting the fixture payload would have proved only that the seeder ran.

Each invariant also touches a value the subject reads: `checkout.payment` asserts the same `order-total` the confirmation is checked against, so a fast arrival that mispriced the cart cannot reach a green `place-order`.

The equivalent of the whole act-one preamble is now:

```ts
// cypress/e2e/checkout.cy.ts — the beforeEach that replaced four lines with one
beforeEach(() => {
  itinerary().as('returning-shopper').with('checkout-baseline').reach('checkout.payment').run();
});
```

No `.subject()` — the spec body performs the subject, which is the common case. The itinerary is prologue in its entirety.

## 8. The Same Scenario in Gherkin

```gherkin
# cypress/e2e/checkout.feature
Feature: Checkout

  Scenario: a returning shopper pays with a saved card
    Given a returning shopper with a filled cart
    When they pay with their saved card
    Then the order confirmation shows an order number

  Scenario: the cart survives a declined card
    Given a returning shopper who fills their cart
    When their card is declined
    Then the cart still holds their items
```

The two `Given`s are the whole mode vocabulary. *"with a filled cart"* is a claim about the world — the reader is told they don't care how — so it takes the edge's `fast()`. *"who fills their cart"* is a claim about doing, so it takes the same edge's `ui()`. One edge, two implementations, and the sentence picks. The second scenario phrases it imperatively because a declined card in a hand-filled cart is a different bug report from a declined card in a seeded one.

### Raising exactly one hop

```gherkin
  @ui:auth
  Scenario: the sign-in form survives the checkout redirect
    Given a returning shopper with a filled cart
    When they pay with their saved card
    Then the order confirmation shows an order number
```

`@ui:auth` raises the `auth` edge alone. `fill-cart` and `checkout-shipping` stay fast; `place-order` was never fast to begin with. The run log names each hop with the reason it resolved that way — `auth — edge-tag`, `fill-cart — default`, `place-order — no-fast-impl` — so a hop-3 failure is diagnosable instead of a bare timeout.

## 9. The Step Definitions

Given routes and nothing else. It contains no assertion, because the arrival invariants in the graph already own that job and duplicating them in the step is how they drift apart.

```ts
// cypress/e2e/steps/checkout.steps.ts
import { Before, Given, When, Then } from '@badeball/cypress-cucumber-preprocessor';
import { itinerary, parseTags, type ModeOverrides } from '../../support/itinerary';
import { payWithSavedCard } from '../../steps/checkout';

let overrides: ModeOverrides = {};

Before(({ pickle, gherkinDocument }) => {
  overrides = parseTags(
    pickle.tags.map((t) => t.name),
    gherkinDocument.feature?.tags.map((t) => t.name) ?? [],
  ).overrides;
});

const toFilledCart = () =>
  itinerary()
    .as('returning-shopper')
    .with('checkout-baseline')
    .reach('cart.filled')
    .withOverrides(overrides);

// Declarative: "with" is a claim about the world — fast-eligible.
Given('a returning shopper with a filled cart', () => {
  toFilledCart().run();
});

// Imperative: "who fills" is a claim about doing — walks the UI, tag or no tag.
Given('a returning shopper who fills their cart', () => {
  toFilledCart().forceUi('fill-cart').run();
});

When('they pay with their saved card', () => {
  payWithSavedCard('card-primary');
});

// Then is exempt from the no-assertions rule: asserting is what it is for.
Then('the order confirmation shows an order number', () => {
  cy.getByCy('order-confirmation')
    .should('be.visible')
    .and('contain', 'Thanks for your order');
  cy.getByCy('order-number')
    .should('have.attr', 'data-cy-value')
    .and('match', /^ORD-\d+$/);
});
```

`forceUi('fill-cart')` raises; it can never lower. Had `fill-cart` fallen inside a declared subject, the call would have been a silent no-op rather than an error — the floor was already `ui`.

## 10. Before and After

Whole spec file, eleven scenarios, on the same CI runner:

| | Prologue per scenario | File wall clock | Notes |
|---|---|---|---|
| Act one (click-through preamble) | ~38s | 7m 40s | every scenario re-walks login, cart, shipping |
| Act two, fast | ~1.6s | 1m 55s | prologue seeded; `place-order` still walked |
| Act two, `ITINERARY_MODE=full` | ~34s | 7m 05s | nightly tier; every reducible hop walked for real |
| Act two, `@ui:auth` only | ~10s | 3m 10s | one hop raised, the rest seeded |

Full mode is not quite act one because it is honest about what it cannot do: it walks every hop that has a `ui()` and reports any that does not. This graph has none — every edge here is reducible — but a suite with a "three years of billing history" state would see the difference in the log rather than in a silently shorter run.

## What This Layer Bought

| Change later | Diff required |
|--------------|---------------|
| Shipping becomes two steps instead of one | `checkout-shipping`'s `ui()` only — every spec's prologue is unaffected |
| A new spec needs a filled cart | One line: `.reach('cart.filled')` |
| Login form redesign | `signIn` only; every fast prologue never touched it |
| Cart pricing changes | The `checkout.payment` invariant — which is where you want to find out |
| Backend drops the `checkout_draft` seam | `checkout-shipping` loses its `fast()`; the graph resolves it `no-fast-impl` and the suite slows down loudly rather than passing on stale seeded state |

The honest cost: this graph is 90 lines of declaration plus two backend scenarios, and it earns none of that back on the first spec. Nine specs re-walking the same four hops is what paid for it. Declare it when the prologue is being re-walked, not when the flow is first written.
