# Network Discipline & Anti-Flake

Flake is almost never random — it's an unstated race made visible by load. This file is the discipline that removes the races.

## Intercept Discipline

| Rule | Why |
|------|-----|
| **Intercept BEFORE the action that triggers the request** | `cy.intercept` registered after the click can miss the request entirely — the canonical ordering race |
| **Alias everything you'll wait on** | `cy.intercept('POST', '/api/orders/').as('placeOrder')` — waits become deterministic and self-documenting |
| **Assert the response, not just receipt** | `cy.wait('@placeOrder').its('response.statusCode').should('eq', 201)` — a wait that "passed" on a 500 hides the actual failure behind a later DOM assertion |
| **`cy.wait('@alias')` over DOM-settling** | Waiting for a spinner to disappear couples the test to loading-UI implementation; waiting on the aliased request couples it to the actual dependency |
| **`cy.wait(ms)` is banned** | A fixed sleep is a race with a coin flip attached. There is always an observable event (intercept alias, `data-cy-flag-*`, element state) to wait on instead |

```ts
cy.intercept('GET', '/api/search*').as('search');   // 1. intercept
cy.getByCy('apply-filters').click();                 // 2. act
cy.wait('@search').its('response.statusCode').should('eq', 200); // 3. deterministic wait
cy.getByCy('filter-results').should('be.visible');   // 4. assert UI
```

## Retry-Ability Rules

Cypress retries **queries and the assertions chained to them** — anything that breaks that chain reintroduces flake:

1. **No saved element references.** `const btn = cy.getByCy(...)` then using `btn` later operates on a possibly-detached snapshot. Re-query every time; queries are cheap.
2. **Compound assertions go in `.should(callback)`**, which retries as a unit:
   ```ts
   cy.getByCy('cart-line').should(($lines) => {
     expect($lines).to.have.length(2);
     expect($lines.first().attr('data-cy-id')).to.eq('anodized-camp-mug');
   });
   ```
3. **No chain-breaking `.then()` mid-assertion.** `.then()` runs once and does NOT retry — using it to read a value and assert freezes the race:
   ```ts
   // WRONG: .then snapshots once
   cy.getByCy('cart-count').then(($el) => expect($el.text()).to.eq('2'));
   // RIGHT: retried until true or timeout
   cy.getByCy('cart-count').should('have.text', '2');
   ```
   `.then()` is for branching on a *settled* value (post-`cy.wait` response bodies), never for assertions on live DOM.
4. **Conditional testing is banned.** `if ($el.length) {...}` means the test doesn't know what state it's in — seed the state so you do. This extends to routing: an itinerary's mode and route resolve **statically**, from declared edges and tags, before a single command is enqueued. An edge whose availability is decided by reading the page — "if the cart badge is empty, add an item" — is conditional testing wearing a graph costume, and is banned in exactly the same way and for exactly the same reason. If the route depends on what you find, you did not know the state you started in.
5. **`testIsolation` stays ON.** Cross-test state reuse is what `cy.session` and fixture seams are for.

## Arrival Invariants

A wait proves a request finished; it does not prove you are where you think you are. When a hop is fast-forwarded through a seam, nothing observed the app at all — so the state a spec believes it is in is an assumption held only by the fixture. Every state in the graph therefore declares an **arrival invariant**: a small assertion that runs after arriving via a fast edge, and again at the terminal state.

```ts
state('cart-filled', {
  entry: '/cart',
  assert() {
    cy.getByCy('cart-line').should('have.length', 2);
    cy.getByCy('cart-subtotal').shouldHaveCyValue(2400);
  },
});
```

Authoring rules, all of which are this file's existing rules applied at a boundary:

| Rule | Why |
|------|-----|
| **`.should`, never `.then` + `expect`** | Rule 3 above. The invariant runs at the least settled moment in the test — right after a hop that did no waiting of its own |
| **Never conditional** | Rule 4. An invariant that tolerates two shapes of world asserts nothing about which one you got |
| **Read the app's own surface, not the fixture payload** | Asserting the ids the seam returned proves the seam echoed itself. Assert a rendered `data-cy-value` or a real API response — the thing the subject will read |
| **Touch at least one value the subject reads** | An invariant that checks a value nothing downstream uses will pass through the exact drift it exists to catch |
| **Keep it cheap** | It runs on every fast arrival on every spec. One or two assertions against an already-loaded page, not a page tour |

This generalizes `cy.session`'s `validate` (see `jump-to-sut.md`) from the auth hop to every hop. The payoff is the same: a mis-executed fast hop fails **at the boundary**, naming the state it failed to reach, instead of surfacing three commands later as an element-not-found in a region the spec was not about. Without the invariant, a seam that silently stopped populating cart lines shows up as "checkout button not visible" — and the hour you spend in the checkout code is the cost of the assertion you did not write.

Fast arrivals get checked; `ui` arrivals do not need to, because a `ui()` edge asserted its own structural postconditions on the way through — that is the step layer's contract, not an extra.

## Worked Example: The SSR Hydration Race

Symptom (Vite SSR, React 18): spec clicks "Add to cart" immediately after `cy.visit`; the click lands, nothing happens, no error — the spec times out waiting for the cart count. Passes locally, fails ~20% on CI.

Cause: with SSR, the element is **visible and actionable before React hydrates**. Cypress's actionability checks pass (it's a real, visible button) but no event handler is attached yet — the click is swallowed. Slower CI machines widen the pre-hydration window, hence the CI-only flake.

Fix — make hydration observable and gate on it:

```tsx
// App shell: flip a flag when hydration completes
function HydrationFlag() {
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);          // effects run only after hydration
  return <div style={{ display: 'contents' }} {...cyFlag('hydrated', String(hydrated))} />;
}
```

```ts
// support: one guard, used by the standard visit hook (see jump-to-sut.md)
Cypress.Commands.add('visitHydrated', (path: string) => {
  cy.visit(path);
  cy.get('[data-cy-flag-hydrated="true"]', { timeout: 10_000 });
});
```

Alternative when you can't touch the app shell: wait on the first data request the hydrated app always makes (`cy.intercept('GET', '/api/session').as('boot'); cy.visit(path); cy.wait('@boot')`). The flag is preferred — it observes hydration itself, not a proxy.

The React `useEffect` above is the vehicle, not the principle — any framework's "client has taken
over" signal works the same way: Vue's `onMounted`, Svelte's `onMount`, Angular's
`AfterViewInit` all fire only after the client-side instance is live, same as a post-hydration
React effect. In a server-rendered Elixir app the equivalent signal is the client-side connect
callback — Hologram's page-mount hook or a LiveView's `handle_params`/`mounted()` JS hook firing
after the socket connects — flip the same `data-cy-flag-hydrated` (or `data-cy-flag-connected`)
attribute from there instead of a `useEffect`.

## The Same Principle in Playwright

`page.route()` is Playwright's interception analogue of `cy.intercept`, and `page.waitForResponse`
(or the auto-waiting built into `expect(locator)`) replaces `cy.wait('@alias')`:

```ts
await page.route('**/api/orders/', (route) => route.continue()); // register BEFORE the action
const [response] = await Promise.all([
  page.waitForResponse((r) => r.url().includes('/api/orders/') && r.request().method() === 'POST'),
  page.getByTestId('place-order').click(),
]);
expect(response.status()).toBe(201);
```

The same ordering race applies — `page.route`/`waitForResponse` registered after the triggering
action can miss the request, so `Promise.all` (or an equivalent race-avoidance pattern) around
the action and the wait is not optional. `page.route` can also fulfill a fake response for the
edge/error tier, same role as `cy.intercept(...)` with a stubbed body. There is no direct
equivalent of `cy.wait(ms)` to ban here since Playwright has no bare sleep-and-hope helper in its
assertion API — resist the temptation to reach for `page.waitForTimeout` for the same reason.

## Flake Triage Classification

| Class | Signature | Fix |
|-------|-----------|-----|
| **Race** | Fails on slow CI, passes locally; failure point wanders | Intercept-before-action; hydration guard; `.should` not `.then` |
| **Stale session** | First authenticated call 401s; fails only mid-run | Add/repair `cy.session` `validate` callback |
| **Seed leak** | Fails only after certain other specs; wrong entities present | Seed-owned reset; namespace by run id; kill `after()`-dependence |
| **Regression** | Fails deterministically once reproduced with same seed | It's a bug — file it; the test did its job |
| **Fixture drift** | Passes under `ITINERARY_MODE=full`, fails fast — or the reverse; the arrival invariant for a state fails while every spec that walks there passes | An edge's `fast()` no longer produces what its `ui()` produces. Fix the seam, not the invariant; if the invariant was what drifted, it was asserting the payload instead of the app's read surface |

Rule: reproduce before you patch; 3 consecutive green runs before you declare a fix.

## Terminal-State Checkpoints (Visual & A11y)

Run expensive whole-page checks only at **flow-terminal states** — the settled screens a flow ends on (order confirmation, populated dashboard) — not after every step:

```ts
payWithSavedCard();
cy.getByCy('order-confirmation').should('be.visible');
// terminal state reached — now checkpoint:
cy.injectAxe();
cy.checkA11y('[data-cy="order-confirmation"]');           // a11y at the settled screen
cy.getByCy('order-confirmation').screenshot('checkout-confirmation'); // visual baseline
```

Per-step screenshots and axe runs multiply runtime and produce diff noise from transient states; terminal-state checkpoints catch the same regressions at a fraction of the cost. Scope screenshots to a `data-cy` region, not the viewport, so unrelated page changes don't churn baselines.
