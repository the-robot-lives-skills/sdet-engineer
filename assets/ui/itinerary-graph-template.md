# Itinerary Graph Worksheet

Fill this out per app before or alongside writing `cypress/itinerary/graph.ts`. It exists so the
graph gets designed on paper first — states, edges, and the subject floor — rather than discovered
one broken `.reach()` call at a time. See [itinerary-runtime/README.md](itinerary-runtime/README.md)
for the library and [../../references/ui/itinerary-layer.md](../../references/ui/itinerary-layer.md)
for the rules this worksheet is enforcing.

Rows marked *example* are illustrations from the storefront fixture used in
`itinerary-runtime/resolve.test.ts` and `cypress-cucumber-starter.md` — replace them, don't extend
them.

## State Inventory

One row per `state()` call. `assert()` is not optional — `validateGraph()` throws if a declared
state has none (see "Keeping fast mode honest" in `itinerary-layer.md`).

| State | Entry route | `assert()` — what read surface it observes | Notes |
|-------|-------------|---------------------------------------------|-------|
| *anon* | */* | *`cy.getByCy('nav-account-link')` should not exist* | *unauthenticated landing* |
| *authed* | */account* | *`cy.getByCy('nav-account-link')` visible + `data-cy-value` = session email* | *reads the real nav, not a stubbed one* |
| *cart.filled* | */cart* | *`cy.getByCy('cart-item-count').shouldHaveCyValue(n)`* | *n comes from the seed receipt, not a hardcoded literal* |
| | | | |
| | | | |

## Edge Inventory

One row per `edge()` call. "Irreducible?" means the edge declares no `ui()` — full mode cannot
walk it and must report it (`plan.irreducible`), never silently skip it. "Fixture seam" names the
seam from [fixture-seams.md](../../references/ui/fixture-seams.md) that the `fast()`
implementation calls — leave blank only when the edge has no `fast()` at all.

| Edge | From | To | Has `ui()`? | Has `fast()`? | Irreducible? | Fixture seam powering `fast()` | Advisory cost (fast/ui, ms) |
|------|------|----|-------------|----------------|--------------|--------------------------------|------------------------------|
| *auth* | *anon* | *authed* | *☑ (`cy.loginViaAuthentik`)* | *☑* | *☐* | *`create-account`* | *300 / 12000* |
| *fill-cart* | *authed* | *cart.filled* | *☑* | *☑* | *☐* | *`seed-entities` (`checkout-baseline`)* | *250 / 9000* |
| *aged-account* | *authed* | *loyalty.tier3* | *☐* | *☑* | *☑* | *`seed-entities` (backdated purchase history — no UI path exists to fabricate 3 years of orders)* | *400 / —* |
| | | | ☐ | ☐ | ☐ | | |
| | | | ☐ | ☐ | ☐ | | |

## Subject-Declaration Worksheet

Most specs need **no** row here — the common case is the spec body performs the subject and the
whole itinerary is prologue (`itinerary().reach('cart.filled').run()` followed by the actual test
actions and assertions, with no `.subject()` call at all). Only list a spec here when it calls
`.subject()` — i.e. when the itinerary's own run must walk part of the route for real because the
test is about the transition itself, not about what comes after it.

| Spec / scenario | `.subject(from, to)` | Why this one needs it (not the common case) |
|------------------|------------------------|----------------------------------------------|
| *"a returning shopper checks out with a saved card"* | *(none)* | *common case — the spec's own actions ARE the subject; the itinerary only reaches `cart.filled`* |
| *"the checkout form rejects a declined card"* | *`.subject('checkout.payment')`* | *test is specifically about walking the payment step through the UI and observing the decline; fast-forwarding it would fast-forward the very thing under test* |
| | | |

## Arrival-Invariant Review

For every state's `assert()`, confirm it actually reads something the subject reads — an
`assert()` that checks unrelated chrome (e.g. the footer renders) would pass even when the fast
seam silently diverged from what the UI produces.

| State | `assert()` touches ≥1 value the subject actually reads? | If no, what to fix |
|-------|-----------------------------------------------------------|---------------------|
| *cart.filled* | *☑ — item count and line total both come from the same cart API the checkout page reads* | |
| *authed* | *☑ — nav email matches the seeded account's email* | |
| | ☐ | |
| | ☐ | |

## Coverage Check

Which edges get exercised by the nightly full run (`ITINERARY_MODE=full`), and which are
irreducible and therefore never walked in ui mode no matter what. An edge that is neither
subject-only nor covered by the nightly run has no UI-mode coverage at all — that's a gap to note,
not necessarily fix immediately (see the CI matrix in `cypress-cucumber-starter.md`).

| Edge | Exercised in nightly full run? | Irreducible (never exercised)? | If irreducible, how is correctness otherwise verified |
|------|----------------------------------|----------------------------------|----------------------------------------------------------|
| *auth* | *☑* | *☐* | |
| *fill-cart* | *☑* | *☐* | |
| *aged-account* | *☐* | *☑* | *unit-tested at the seam level (backend test seeds the same fixture scenario and asserts the tier-3 discount applies); no UI path exists to create the precondition, so this is accepted, documented risk, not an oversight* |
| | ☐ | ☐ | |
