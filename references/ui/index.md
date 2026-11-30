# UI Automation Architecture

The entry point for every UI-automation file in this directory. It states the three-layer rule the sibling files assume, the core stances that make a UI suite survivable, an honest Cypress-vs-Playwright selection guide, and the rule for how few E2E tests you actually need. Read this before opening any layer file; the decision router at the bottom says which one.

## The Three-Layer Rule

Every UI suite that survives more than a year separates three concerns that beginners fuse into one file. The layers are not optional decoration — each exists because a specific class of change would otherwise touch every spec. Two further layers are optional: an *itinerary* between the steps and the specs, and a Gherkin overlay above them.

```
  ┌──────────────────────────────────────────────────────────┐
  │  FEATURES / STEP DEFS Given a shopper with a filled cart │  optional Gherkin overlay
  ├──────────────────────────────────────────────────────────┤
  │  SPECS            "given a seeded cart, checkout works"  │  business assertions
  ├──────────────────────────────────────────────────────────┤
  │  ITINERARY        itinerary().reach('cart-filled').run() │  optional: how a spec ARRIVES
  ├──────────────────────────────────────────────────────────┤
  │  STEPS / REGIONS  addToCart(sku), payWithSavedCard()     │  flow verbs, navigation
  ├──────────────────────────────────────────────────────────┤
  │  COMMANDS         cy.getByCy('product-card')             │  the ONLY place selectors live
  ├──────────────────────────────────────────────────────────┤
  │  SELECTOR SCHEMA  data-cy / data-cy-id / data-cy-for     │  a contract the app ships
  └──────────────────────────────────────────────────────────┘
```

| Layer | Owns | Never owns | Change that breaks it |
|-------|------|-----------|----------------------|
| **Selector schema** | Semantic attributes on production markup | Styling, layout, copy | Renaming a business concept |
| **Command layer** | Selector strings, retrying queries, assertion helpers | Navigation, business meaning | A DOM restructure inside one region |
| **Steps / regions** | Flow verbs, navigation, waits on aliases | Selector strings, outcome assertions | A flow gaining or losing a screen |
| **Itinerary** *(optional)* | The route to the state a spec is about: states, edges, each edge's `ui()`/`fast()` pair, and per-edge mode resolution | Business assertions, selectors, and every hop inside the declared subject interval — those walk the real UI | A prologue gaining a hop, or a seam changing shape |
| **Specs** | Business outcome assertions, seeded preconditions | Selectors, navigation minutiae | An actual behavior change |
| **Features / step defs** *(optional)* | Gherkin phrasing, and the mapping from a sentence to an itinerary or a step | Any hop's implementation; any assertion | Re-wording a scenario |

The payoff is **blast radius**. A DOM refactor inside the cart drawer touches one command. A checkout flow gaining a confirmation step touches one step function. Only a genuine behavior change should touch a spec. A suite where a CSS-module rename breaks forty specs has no layers — it has forty copies of the same selector.

The failure mode of skipping layers is not that tests do not work; it is that they work until the first refactor, then get deleted rather than repaired. The failure mode of *over*-layering is a builder-chain DSL that fights the runner's retry model — see `step-libraries.md` for why those break. The carve-out is a chain over **plain data**: a plan builder that holds no element reference and enqueues nothing until a terminal `.run()` triggers none of those failures, which is exactly what makes the itinerary layer admissible where a page-object chain is not.

> For the attribute contract those layers rest on, see [selector-schema.md](selector-schema.md).
> For the retrying query implementations, see [command-layer.md](command-layer.md).
> For step functions and region objects, see [step-libraries.md](step-libraries.md).
> For the route graph, the per-edge mode lattice, and the subject floor, see [itinerary-layer.md](itinerary-layer.md).
> For the Gherkin overlay over that graph, see [bdd-cucumber-layer.md](bdd-cucumber-layer.md).

### Deciding Where a Line Goes

Most layering arguments are settled by asking what would have to change for this line to change.

| The line... | Belongs in | Test |
|-------------|-----------|------|
| Contains a selector string | Command layer | Would a DOM restructure change it? Then only one place should hold it |
| Navigates (`cy.visit`, `page.goto`, clicking through to a screen) | Step | Would adding a screen to the flow change it? |
| Waits on a network alias | Step, next to the action that triggers it | The wait and the action that causes it must stay adjacent or the ordering rule is unenforceable |
| Asserts a business outcome ("order total is $42.00") | Spec | Would a product decision change it? |
| Asserts a structural precondition ("the drawer is open") | Step | It is part of the verb's contract, not the test's claim |
| Seeds data | Spec, via a seam helper — or an itinerary edge's `fast()` | The spec declares its own preconditions; a step that seeds *silently* hides them. An itinerary does not — see the echo rule below |
| Logs in | Spec setup, via a session helper — or the first itinerary edge | Same reason — it is a stated precondition, not a flow step |
| Chooses *how* a precondition is reached (walk the UI or hit the seam) | Itinerary edge, resolved per run | Would a mode tag or a `subject()` declaration change it? Then no spec line should hardcode it |
| Names *which* interval is the system under test | Spec, via `.subject(from, to)` | It is the test's claim about what it is testing — the one thing the itinerary must never decide for you |

Two rules resolve the rest:

- **A spec that reads like an English sentence about the product is correctly layered.** If you have to know CSS to read it, a layer is missing.
- **A step that takes a selector as an argument is a command wearing a step's clothes.** Steps take business values (a SKU, an amount); commands take roles and ids.
- **Hidden setup is admissible only when it is echoed.** The rule against a step that seeds is a rule against setup you cannot see in the failure output, not against setup you did not type. An itinerary satisfies it because `.run()` emits a `Cypress.log` per hop naming the edge, the mode it resolved to, and *why* it resolved that way, plus one line for the whole route — so the reader of a red run sees the route that was actually taken, which is more than a hand-written `beforeEach` ever showed them. An itinerary that does not log its hops is the anti-pattern this rule was written about.

### Reading Order

| You are... | Read in this order |
|-----------|-------------------|
| Standing up a suite from nothing | this file → `selector-schema.md` → `fixture-seams.md` → `command-layer.md` → `step-libraries.md` → `jump-to-sut.md` |
| Cutting the prologue cost of a suite that already has seams | `jump-to-sut.md` → `itinerary-layer.md` → `fixture-seams.md` |
| Writing the suite in Gherkin | `itinerary-layer.md` → `bdd-cucumber-layer.md` |
| Fixing an existing suite | this file → `migration-guide.md` → whichever layer the audit implicated |
| Chasing a specific flake | `network-and-antiflake.md` → `../flaky-tests-and-determinism.md` |
| Learning by example | `worked-example-storefront-suite.md`, with this file open alongside |

## Core Stances

These are the positions the rest of the directory assumes. Each is a stance, not a preference: the alternative has a named failure mode.

| Stance | The rule | Why the alternative fails |
|--------|----------|--------------------------|
| **Semantic selectors, shipped to production** | `data-cy` / `data-cy-id` on real markup, no `NODE_ENV` gating | Class and text selectors couple tests to styling and copy — both change for non-behavioral reasons. Gating the attributes off in prod kills prod smoke tests, agentic exploration, and support tooling |
| **Retrying queries, never `.then()` assertions** | Assertions go through the runner's retry mechanism (`.should`, `expect(locator).toHaveText`) | `.then(el => expect(el.text()).to.eq(...))` snapshots the DOM once. Under load the element re-renders and you get detached-element flake that only reproduces on CI |
| **Session reuse with a validate callback** | `cy.session` / `storageState`, and the validate step is mandatory | A restored-but-expired session "succeeds," then the first authenticated request 401s and surfaces as an unrelated element-not-found three commands later |
| **Seed-owned cleanup, not teardown** | Each test seeds a namespaced world and resets *before* it runs | `after()` hooks do not run when a test crashes, the runner is killed, or CI times out. Cleanup that depends on a successful finish leaves debris that poisons the next run |
| **Terminal-state-only visual and a11y checkpointing** | Screenshot and axe at settled flow-terminal screens, scoped to a region | Per-step checks multiply runtime and diff transient states — spinners, partial hydration — producing noise that trains people to approve baselines blind |
| **Fast-forward the prologue, never the subject** | Setup hops may run through gated seams; every edge inside the declared subject interval walks the real UI, and an override may only ever *raise* a hop toward `ui` | A suite that fast-forwards the thing it is testing proves the seam works, not the product. A suite that walks every prologue hop pays the full UI cost on every test to re-prove what some other spec already owns |
| **One integration test per seam** | Prove the wiring once; prove behavior below the UI | N end-to-end tests over the same seam cost N × the slowest layer and fail for N unrelated reasons |

## Cypress vs Playwright

Both are good. They fail differently, and the difference is architectural rather than cosmetic. Pick on constraints, not taste.

| Dimension | Cypress | Playwright |
|-----------|---------|-----------|
| **Architecture** | Test code runs **in the browser**, in the same event loop as the app | Test code runs **out of process**, driving the browser over CDP/WebSocket |
| **Consequence** | Direct access to app internals (`cy.window()`, stubbing app globals); but the runner shares the page's fate | Full isolation from the app; but reaching into app internals requires `page.evaluate` round-trips |
| **Retry model** | Command queue with built-in retry-ability on queries + `.should` chains | Auto-waiting locators; `expect(locator)` assertions poll until timeout |
| **Multi-tab / multi-window** | Not supported — a documented architectural limit | First class: `context.waitForEvent('page')` |
| **Multi-origin** | `cy.origin()` blocks, with restrictions on what crosses the boundary | Native — a context navigates anywhere |
| **Parallelism** | Per-spec-file, coordinated by a dashboard/orchestration service (Cypress Cloud or a self-hosted equivalent) | Per-worker in-process, `workers: N`, no external service needed |
| **Debugging** | Best-in-class interactive runner: time-travel snapshots, live DOM at each command | Trace Viewer post-hoc: DOM snapshots, network, console, source — excellent, but not live |
| **Component testing** | Mature, first-party, shares the same command vocabulary as e2e | Supported, less mature; many teams use Vitest browser mode or Testing Library instead |
| **Languages** | JS/TS only | JS/TS, Python, .NET, Java |
| **CI cost** | Heavier per-spec startup; parallelism typically wants a paid orchestration tier | Lighter; scales on worker count within a single runner |

### Selection Criteria

| Choose Cypress when | Choose Playwright when |
|--------------------|----------------------|
| Component tests and e2e should share one vocabulary and one config | You need multi-tab, multi-window, or heavy multi-origin flows |
| The team's debugging bottleneck is "why did this fail" and the interactive runner will pay for itself | Tests must run from Python, Java, or .NET |
| The app is a single-origin SPA and the flows are linear | You need cheap parallelism without an orchestration service |
| Engineers already know the command-queue model and are productive | You need mobile-web emulation, or the built-in `toHaveScreenshot` visual pipeline |
| You want the in-browser hooks (stub an app global, read a store directly) | You need API-request testing and browser testing from one runner |

Do not migrate a working Cypress suite to Playwright for performance alone; the layer architecture is what determines suite cost, and it transfers between runners. Migrate when you hit an architectural wall — multi-tab, multi-origin, or a non-JS test language.

> For sequencing an incremental move onto this architecture in either runner, see [migration-guide.md](migration-guide.md).

### Translating the Layer Files to Playwright

The sibling files' examples are Cypress-flavored. Three patterns carry the weight; here are the equivalents.

**Retrying queries.** Cypress's `Cypress.Commands.addQuery` returns a function re-invoked until assertions pass. Playwright's `Locator` is lazy by construction — it resolves at the moment of action or assertion, so the equivalent of a custom query is a plain factory function returning a locator:

```ts
// commands equivalent: a locator factory, not a resolved element
export const byCy = (page: Page, role: string, id?: string) =>
  page.locator(id ? `[data-cy="${role}"][data-cy-id="${id}"]` : `[data-cy="${role}"]`);

// assertion retries because expect(locator) polls, not because we wrote a retry loop
await expect(byCy(page, 'cart-line', 'anodized-mug')).toHaveAttribute('data-cy-value', '2');
```

The Cypress rule "locators are always queries, never `add`" becomes the Playwright rule "**never `await locator.textContent()` and assert on the string**" — that is the same one-shot snapshot, with the same detached-element flake.

**Session reuse.** `cy.session(name, setup, { validate })` maps to `storageState`: log in programmatically once in a setup project, write the state to disk, and load it per context.

```ts
// global-setup.ts — programmatic login, then persist
const ctx = await browser.newContext();
await ctx.request.post('/api/auth/token/', { data: { username, password } });
await ctx.storageState({ path: 'state/shopper.json' });
```

`storageState` has **no validate hook**. The stale-session failure mode does not disappear — it just stops being caught for you. Add an explicit validation step in a fixture (hit an authenticated endpoint, assert 200) before the first navigation, or re-mint state per shard.

**Network interception.** `cy.intercept` maps to `page.route` (and `context.route` for whole-context rules). The intercept-before-the-action ordering rule is identical, and so is the failure when you break it.

```ts
await page.route('**/api/orders', route => route.fulfill({ status: 500, body: '{}' }));
const resp = page.waitForResponse(r => r.url().includes('/api/orders'));  // arm BEFORE click
await byCy(page, 'place-order').click();
await resp;
```

> For interception discipline and the races it prevents in either runner, see [network-and-antiflake.md](network-and-antiflake.md).

## Where E2E Belongs

E2E is the most expensive test per unit of information in the suite. It is worth paying for exactly one thing: **proof that the pieces are wired together in a real browser against a real backend.** Everything else it appears to prove is proven cheaper below.

| E2E proves | Prove below instead |
|-----------|---------------------|
| Routing, auth, session, CSRF, and the build actually cohere | Business rules — unit tests |
| A user can traverse the critical journey end to end | Component rendering and interaction — component tests |
| The deployed bundle loads and hydrates | API contracts — contract tests |
| Third-party embeds (payments, maps) initialize | Validation and error copy — component tests with stubbed responses |

**The journey budget.** A product typically justifies five to twelve E2E journeys. The qualifying test: *if this journey broke silently for a day, would it be a revenue or trust incident?* Signup, login, the primary conversion path, and the primary retention path qualify. "Sorting the table by price descending" does not — that is a component test.

Error paths are the common over-reach. Test *one* representative failure end to end (a payment decline, because it crosses the same third-party seam the happy path does) and stub the rest at the network layer where they cost milliseconds.

**Building the journey inventory.** Do not derive it from the UI; derive it from what the business measures.

| Step | Output |
|------|--------|
| List the funnel stages and the retention loop the product reports on | Candidate journeys |
| For each, name the single revenue-or-trust consequence of silent breakage | Justification, or elimination |
| Collapse variants — "checkout with saved card" and "checkout with new card" are one journey with two seam-level branches | A short list |
| Mark which cross a third-party boundary (payments, auth provider, maps) | The ones that genuinely need the real stack |
| Everything remaining that failed the consequence test | Push down to component or contract tests |

The result is your budget. Adding a journey later means removing one or explicitly raising the budget — otherwise the list grows monotonically and the suite regresses to the anti-pattern below.

**Anti-pattern: the E2E regression suite.** Teams grow E2E coverage because it is the only layer that catches the current bug. Each addition is locally rational and globally fatal: the suite reaches 40 minutes, becomes flaky at scale, gets a retry policy, then gets ignored. When you find yourself adding an E2E test for a business rule, the correct fix is a missing seam below it.

### Below E2E: What the Other UI Tiers Are For

E2E is one of four tiers that all run against UI code. Choosing the wrong tier is the most common cause of a slow suite, and the choice is usually obvious once the tiers are named.

| Tier | Runs against | Backend | Answers |
|------|-------------|---------|---------|
| **Component** | One component, mounted in isolation | Fully stubbed | Does this component render and behave correctly for these props and interactions? |
| **Integration / region** | A composed region or route, mounted with a router and store | Stubbed at the network seam (MSW, `page.route`) | Do these components cooperate, and does the region handle loading, empty, and error states? |
| **E2E** | The deployed app in a real browser | Live, with fixture seams | Is it wired together? |
| **Visual / a11y checkpoint** | A settled region at a terminal state | Whatever the host tier uses | Does it look right and is it operable by assistive tech? |

Two placement rules do most of the work:

- **Error and empty states belong at the integration tier**, not E2E. Stubbing a 500 costs milliseconds there and a full deployed stack at E2E; and you can enumerate every failure shape instead of the one you can provoke for real.
- **A component test that mounts five components and stubs a router is an integration test.** Name it that, put it in that tier's budget, and stop expecting component-tier runtime from it.

Both Cypress and Playwright support component testing, but the ecosystems differ: Cypress component mode shares the same command vocabulary and config as its e2e mode, which is a real advantage for the layer architecture here. On Playwright, many teams run components under Vitest browser mode or Testing Library instead and reserve Playwright for integration and E2E. Either is fine; what matters is that the tiers exist and have separate budgets.

> For the concrete runtime budgets and CI gates per tier, see [migration-guide.md](migration-guide.md).
> For layer allocation across the whole suite, not just UI, see [../test-strategy-and-architecture.md](../test-strategy-and-architecture.md).
> For tiering these journeys into PR / merge / nightly gates, see [../ci-test-orchestration.md](../ci-test-orchestration.md).

## Decision Router

| I need to... | Open |
|-------------|------|
| Define or audit the attribute contract on the app's markup | [selector-schema.md](selector-schema.md) |
| Write or fix custom locator commands; understand query vs action | [command-layer.md](command-layer.md) |
| Decide between a step function, a region object, or inline commands | [step-libraries.md](step-libraries.md) |
| Give tests a way to create accounts, seed data, and reset state | [fixture-seams.md](fixture-seams.md) |
| Cut the time every spec spends logging in and navigating | [jump-to-sut.md](jump-to-sut.md) |
| Generalize that from one hop to every setup hop; declare states, edges, and modes | [itinerary-layer.md](itinerary-layer.md) |
| Drive that graph from `.feature` sentences and tags | [bdd-cucumber-layer.md](bdd-cucumber-layer.md) |
| Stop intermittent failures; get interception ordering right | [network-and-antiflake.md](network-and-antiflake.md) |
| Automate a native macOS, Windows, or Linux desktop app | [desktop-app-ui-testing.md](desktop-app-ui-testing.md) |
| Add screenshot diffing without inheriting a flaky, abandoned suite | [visual-regression-testing.md](visual-regression-testing.md) |
| Have an agent explore an app and propose annotations and specs | [agentic-exploration.md](agentic-exploration.md) |
| Move an existing rough suite onto this architecture, ROI-ordered | [migration-guide.md](migration-guide.md) |
| See one flow implemented through every layer end to end | [worked-example-storefront-suite.md](worked-example-storefront-suite.md) |
| Judge whether a real person can complete the task at all | [../ux-and-usability-testing.md](../ux-and-usability-testing.md) |
| Classify and structurally fix a flaky test | [../flaky-tests-and-determinism.md](../flaky-tests-and-determinism.md) |

## Common Failure Modes

| Symptom | Root cause | Fix |
|---------|-----------|-----|
| A CSS rename breaks dozens of specs | No selector schema; selectors inlined in specs | Attribute contract + command layer |
| "Our custom commands made it flakier" | Locators implemented as actions, not retrying queries | See the query/action table in `command-layer.md` |
| Passes locally, fails on CI | Unstated race — interception registered after the action, or hydration not awaited | Intercept-before-action; hydration flag |
| Fails only after certain other specs run | Shared mutable seed data | Namespaced seeds, reset-before not clean-after |
| Suite grew to 45 minutes | E2E used as the regression layer | Move business rules down; enforce a journey budget |
| Visual baselines are always "approve all" | Full-page screenshots at unsettled states | Region-scoped, terminal-state-only |
| Login is 40% of runtime | No session reuse, or reuse without validate so it was disabled | Programmatic login + session cache + validate |
