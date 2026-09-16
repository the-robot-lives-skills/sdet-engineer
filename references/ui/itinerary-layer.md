# The Itinerary Layer — Fast-Forward the Prologue, Never the Subject

`jump-to-sut.md` solved this for auth: stop re-earning login through the UI in every spec. Creating a user, filling a cart, provisioning an org are the same shape. The itinerary layer generalizes the trick into a declared state graph where every hop has both a UI implementation and a fast one, and a plan decides — statically, before a single command is enqueued — which hops are prologue and which are the system under test.

The name is deliberate. A **journey** in this skill means a budgeted E2E flow (`index.md`, "Where E2E Belongs"). An **itinerary** is the plan for reaching a point in one. Never use "journey" for this layer.

Reference implementation: `assets/ui/itinerary-runtime/` (`types.ts`, `graph.ts`, `resolve.ts`, `run.ts`, `builder.ts`, `cucumber.ts`, `index.ts`, and the planner's own tests in `resolve.test.ts`). Every code block below is an extract from those files.

## Where It Sits

```
  ┌──────────────────────────────────────────────────────────┐
  │  FEATURES         Given a shopper with a filled cart     │  optional Gherkin overlay
  ├──────────────────────────────────────────────────────────┤
  │  STEP DEFS        bind sentences to edges + modes        │  see bdd-cucumber-layer.md
  ├──────────────────────────────────────────────────────────┤
  │  ITINERARY        reach('checkout.payment')              │  THIS FILE — the plan
  ├──────────────────────────────────────────────────────────┤
  │  STEPS / REGIONS  addToCart(sku), payWithSavedCard()     │  edge ui() bodies
  │  FIXTURE SEAMS    cy.seed, cy.createAccount              │  edge fast() bodies
  ├──────────────────────────────────────────────────────────┤
  │  COMMANDS         cy.getByCy('product-card')             │  the ONLY place selectors live
  ├──────────────────────────────────────────────────────────┤
  │  SELECTOR SCHEMA  data-cy / data-cy-id / data-cy-for     │  a contract the app ships
  └──────────────────────────────────────────────────────────┘
```

The itinerary layer owns nothing new. It *composes* the layers below: an edge's `ui()` calls step functions, an edge's `fast()` calls fixture seams. The FEATURES/STEP DEFS pair above it is an optional overlay, documented in `bdd-cucumber-layer.md`.

## 1. The Prologue Is the Problem

`jump-to-sut.md` measured one hop: form login at ~12s versus a `cy.session` restore at ~0.3s, which is ~16 min of pure login across 80 tests collapsing to ~30s. Every other setup hop has the same profile, and suites accumulate several of them per spec.

| Prologue hop | Walked through the UI | Through a fixture seam | Ratio |
|---|---|---|---|
| Authenticate (`auth`) | ~12s — visit, type, submit, redirect, hydrate | ~0.3s — `cy.session` restore | 40× |
| Fill a cart with 3 lines (`fill-cart`) | ~9s — 3 product pages, 3 add-to-cart round trips | ~0.25s — one `cy.seed` call | 36× |
| Provision an org with 5 members | ~35s — invite form × 5, accept × 5 | ~0.4s — one seeded scenario | 87× |
| Age an account to 3 billing cycles | not walkable at all | ~0.2s | irreducible |

A checkout spec that walks all of it pays ~21s before its first meaningful command. A 60-spec suite pays ~21 minutes of prologue. Fast-forwarded, the same prologue costs under a second per spec — and, more importantly, removes 60 chances for the login and cart UI to flake from specs that are not about login or carts.

The rule the whole layer exists to enforce: **fast-forward the prologue, never the subject.** A suite where every hop is fast is not a UI suite; a suite where every hop is UI is the 21-minute one. The itinerary is the place that decision gets made once, explicitly, per spec.

## 2. The State Graph

States declare where you can be. Edges declare how to get between them — **both ways**, a real walk and a fast-forward.

```ts
// types.ts
export interface EdgeSpec {
  name: EdgeName;
  from: StateName;
  to: StateName;
  /** Walk it for real. Absent => irreducible: full mode cannot exercise this hop. */
  ui?: (ctx: Ctx) => void;
  /** Fast-forward it through a gated fixture seam. Absent => must always walk the UI. */
  fast?: (ctx: Ctx) => void;
  /**
   * Advisory hop weight in ms, used only to pick among interchangeable prologue
   * routes. Being wrong costs seconds, never truth — prologue routes are
   * interchangeable by contract, and the arrival invariant proves the end state.
   */
  cost?: Partial<Record<Mode, number>>;
}

export interface StateSpec {
  name: StateName;
  /** Deep-linkable route this state is reachable at, if any. */
  entry?: string;
  /**
   * Arrival invariant. Runs after arriving via a fast edge, and at the terminal
   * state. MUST use retrying assertions (.should) — never .then + expect, never a
   * conditional. MUST observe the app's own read surface (a real API response or a
   * rendered data-cy-value), and SHOULD touch at least one value the subject reads.
   */
  assert?: () => void;
}
```

Declaration is data. `graph.ts` imports nothing from Cypress, touches no DOM, and enqueues no command — edge implementations are stored as functions and invoked only by `run.ts`. Validation is eager, so a typo in a state name fails at load time rather than as an unroutable itinerary halfway through a suite:

```ts
// graph.ts
export function validateGraph(graph: Graph = defaultGraph): void {
  const problems: string[] = [];
  for (const e of graph.edges) {
    if (!graph.states.has(e.from)) problems.push(`edge "${e.name}" leaves undeclared state "${e.from}"`);
    if (!graph.states.has(e.to)) problems.push(`edge "${e.name}" enters undeclared state "${e.to}"`);
  }
  for (const s of graph.states.values()) {
    if (!s.assert) {
      problems.push(
        `state "${s.name}" declares no assert(); a fast arrival here cannot be verified ` +
          `(see itinerary-layer.md — "Keeping fast mode honest")`,
      );
    }
  }
  if (problems.length) throw new GraphError(`graph validation failed:\n  - ${problems.join('\n  - ')}`);
}
```

Two more load-time refusals in `edge()`: a duplicate edge name, and an edge that declares neither `ui()` nor `fast()` — `` `edge "${name}" declares neither ui() nor fast(); it can never be traversed` ``.

### The Worked Graph

The storefront graph `resolve.test.ts` plans against — five states, four edges, costs on the two hops whose UI cost is worth measuring:

```ts
// resolve.test.ts — the fixture the planner's own tests use
function fixture(): Graph {
  const g = createGraph();
  state('anon', { assert: noop }, g);
  state('authed', { assert: noop }, g);
  state('cart.filled', { assert: noop }, g);
  state('checkout.payment', { assert: noop }, g);
  state('order.placed', { assert: noop }, g);

  edge('anon', 'authed', { name: 'auth', ui: noop, fast: noop, cost: { fast: 300, ui: 12_000 } }, g);
  edge('authed', 'cart.filled', { name: 'fill-cart', ui: noop, fast: noop, cost: { fast: 250, ui: 9_000 } }, g);
  edge('cart.filled', 'checkout.payment', { name: 'begin-checkout', ui: noop, fast: noop }, g);
  edge('checkout.payment', 'order.placed', { name: 'pay', ui: noop, fast: noop }, g);
  return g;
}
```

In a real suite the `noop`s are the layers below: `ui: () => { fillLoginForm(profile); }` from `step-libraries.md`, `fast: () => { cy.loginAs(profile); }` from `jump-to-sut.md`, and states carry an `entry` deep link plus a real `assert`. Name edges explicitly — `@ui:auth` reads far better than `@ui:anon->authed`, which is what the default `` `${from}->${to}` `` would give you.

## 3. Fluent Sugar Over a Resolved Plan

```ts
// a spec whose subject is payment; everything before it is prologue
itinerary()
  .as('returning-shopper')
  .with('checkout-baseline')
  .reach('order.placed')
  .subject('checkout.payment')
  .run();
```

The surface, from `builder.ts`:

| Method | Effect |
|---|---|
| `.as(profile)` | Who is travelling. `Thunk<string>` — literal or function |
| `.with(scenario)` | Which seeded world. `Thunk<string>` |
| `.set(key, value)` | Any other context key. `Thunk<unknown>` |
| `.from(state)` | Origin. Defaults to `'anon'` |
| `.reach(state)` | Target. Route to it is **searched** |
| `.through(...states)` | Pin intermediate states; each leg is planned separately and concatenated |
| `.subject(from, to?)` | The interval that IS the system under test. `to` defaults to the terminal state |
| `.forceUi(...edges)` | Raise named hops to ui |
| `.forceFast(...edges)` | Lower named hops to fast — cannot reach subject edges |
| `.withOverrides(extra)` | Merge tag-derived overrides (see `cucumber.ts`) |
| `.plan(ctx?)` | Resolve without executing — what the unit tests and the linter use |
| `.run()` | **The only call that enqueues anything** |

```ts
// builder.ts
  /** Resolve without executing — what the unit tests and the linter use. */
  plan(ctx: Ctx = {}): Plan {
    if (!this.target) throw new Error('[itinerary] no target: call .reach(state) before .plan()/.run()');
    // ... single-leg and waypoint-concatenating branches ...
  }

  private context(): Ctx {
    const ctx: Ctx = {};
    for (const [key, value] of this.ctxThunks) ctx[key] = resolveThunk(value, ctx);
    return ctx;
  }

  /** The only call that enqueues anything. */
  run(): void {
    const ctx = this.context();
    runPlan({ graph: this.graph, plan: this.plan(ctx), ctx });
  }
```

## 4. Why This Is NOT the Rejected Builder Chain

`step-libraries.md` rejects builder-chain DSLs — `new CheckoutPage().openCart().removeItem('stove').expectCount(1).checkout()` — for three reasons: methods run **synchronously at enqueue time** so any captured state is stale by execution; **saved element references** defeat query retry-ability and produce detached-element flake; and the chain **implies ordering guarantees Cypress does not provide**, hiding where assertions actually run.

The discriminator is one line: **fluency over a plan is safe; fluency over the DOM is not.**

| Hazard | Rejected chain | Itinerary chain |
|---|---|---|
| Synchronous execution at build time | `.openCart()` clicks now | Every method appends to `ctxThunks`/`overrides` and returns `this` — plain data |
| Saved element references | `this.count`, cached `$el` | No method ever touches an element; `graph.ts` imports no Cypress |
| Implied ordering | Chain order ≠ queue order | Nothing is enqueued until `.run()`; `run.ts` is the only file that enqueues |
| Assertions hidden in the chain | `.expectCount(1)` mid-chain | Assertions are the states' `assert()`, run by `run.ts` at defined points |

`builder.ts` says this in its header: *"Every method returns a new plan description. NOTHING is enqueued until `.run()`. That is the whole discriminator against the builder chains `step-libraries.md` rejects: this chain operates on plain data, holds no element references, and makes no ordering promise the command queue does not already make."*

### The Builder-Argument Rule

The residual form of the same bug survives at the argument position, one layer further from the eye:

```ts
// types.ts
/**
 * Builder arguments are literals or thunks resolved INSIDE .run().
 *
 * This exists to close the residual form of the bug step-libraries.md rejects:
 *   itinerary().as(world.userId)     // world filled by an earlier .then() — STALE
 *   itinerary().as(() => world.userId)  // resolved at run time — correct
 * A synchronous read of an asynchronously-populated binding is the original
 * builder-chain hazard, one layer further from the eye.
 */
export type Thunk<T> = T | ((ctx: Ctx) => T);
```

The rule: **every builder argument is a literal or a thunk.** A literal is fine when it is a literal — `'returning-shopper'`, `'checkout-baseline'`. The moment the value comes from something asynchronous, it must be a thunk, because `.as()` runs at chain-build time and `world.userId` is not populated until the earlier `.then()` executes. `resolveThunk` (in `run.ts`) is called from `context()` inside `.run()`, which is where the binding is finally live.

## 5. Search the Prologue, Declare the Subject

There is an apparent circularity here: the route needs costs, costs are per-mode, mode depends on whether an edge is inside the subject, subject membership is defined against the route. It dissolves once you notice the two halves are governed by different rules.

**Skipped hops are fixture setup.** Their implementation is interchangeable so long as the end state is correct, and the arrival invariant is what proves the end state. So prologue routes are **searched**. Subject intervals **are** the system under test, so they are **declared, never searched**.

Concretely, `planRoute` runs Dijkstra on advisory cost using a single `planningMode` fixed before anything resolves:

```ts
// resolve.ts
/**
 * Shortest route by advisory cost, with hop count and then declaration order as
 * tiebreaks. Deterministic: the same graph always yields the same route.
 *
 * Planning uses a single planningMode (the run default) for weights. That is what
 * makes this non-circular — the run default is known before anything is resolved,
 * so route choice never depends on a per-edge mode that depends on the route.
 */
export function planRoute(
  graph: Graph,
  from: StateName,
  to: StateName,
  planningMode: Mode = 'fast',
): EdgeSpec[] {
```

Determinism is load-bearing and tested both ways — the same graph yields the same route on repeated calls, and changing a prologue cost never changes a resolved subject mode:

```ts
// resolve.test.ts
  it('never lets prologue route choice change a resolved subject mode', () => {
    // The guarantee that makes "search the prologue" safe: whichever way the
    // planner gets there, what the test proves is unchanged.
    const g = fixture();
    const cheap = modes(g, { subject: { from: 'checkout.payment' } });
    g.byName.get('auth')!.cost = { fast: 99_999 };
    const expensive = modes(g, { subject: { from: 'checkout.payment' } });
    expect(expensive.find(([n]) => n === 'pay')).toEqual(cheap.find(([n]) => n === 'pay'));
  });
```

An unroutable target throws (`no route from "anon" to "island"`) rather than silently doing nothing.

**The subject is an interval, not a boundary.** `.subject('cart.filled', 'checkout.payment')` marks exactly the `begin-checkout` hop as ui and leaves `pay` fast — a spec about *entering* checkout, not about paying. `.subject('checkout.payment')` lets `to` default to the terminal state. Bounds are state names; an edge is inside when its whole span lies within the interval. A subject state that is not on the route is an error, with the route printed and the fix named:

```ts
// resolve.ts — subjectMembership
    throw new GraphError(
      `subject state "${subject.from}" is not on the route (${states.join(' -> ')}). ` +
        `Name a state the itinerary actually passes through, or drop .subject() if the ` +
        `spec body performs the subject.`,
    );
```

**The common case needs no `.subject()` at all.** When the spec body performs the subject — the itinerary reaches `/checkout` and the spec then calls `payWithSavedCard()` — the whole itinerary is prologue and `subjectMembership` returns all-`false`. `.subject()` is for the case where the *traversal itself* is under test.

**Banned: edges whose availability depends on observed page state.** `network-and-antiflake.md` bans conditional testing — `if ($el.length) {...}` means the test does not know what state it is in. An edge that is only traversable "if the upsell modal appeared" is that same bug wearing a graph costume. Mode and route resolve statically, before enqueue; `resolve.ts` consults no page state anywhere, by construction:

```ts
// resolve.ts — resolveMode header
 * Note what is NOT here: no consultation of page state. Mode resolves statically,
 * before anything is enqueued. An edge whose availability depends on what is
 * currently rendered is conditional testing wearing a graph costume, and is banned
 * (network-and-antiflake.md).
```

Seed the state so the edge is unconditionally available. If two worlds genuinely diverge, they are two states with two edges, not one conditional edge.

## 6. Mode Resolution — A Lattice With a Floor

`Mode` is an ordered lattice, `fast < ui`. The floor: **every edge in the subject interval runs ui, non-negotiable.** Overrides only ever *raise*. That single asymmetry is why every override is safe by construction and needs no further guarding — no tag, no env var, no call-site flag can ever fast-forward the thing under test.

```ts
// resolve.ts
export function resolveMode(
  edge: EdgeSpec,
  inSubject: boolean,
  overrides: ModeOverrides = {},
): { mode: Mode; reason: ModeReason } {
  if (inSubject) {
    if (isIrreducible(edge)) {
      throw new GraphError(
        `edge "${edge.name}" is inside the subject but declares no ui(). The subject ` +
          `cannot be fast-forwarded — either give the edge a ui() implementation or ` +
          `narrow .subject().`,
      );
    }
    // forceUi on a subject edge is a no-op, not an error: the floor already holds.
    return { mode: 'ui', reason: 'subject-floor' };
  }

  const chain: Array<[Mode | undefined, ModeReason]> = [
    [overrides.callSite?.[edge.name], 'call-site'],
    [overrides.edgeTags?.[edge.name], 'edge-tag'],
    [overrides.scenario, 'scenario-tag'],
    [overrides.feature, 'feature-tag'],
    [overrides.env, 'env-default'],
  ];

  let picked: Mode = 'fast';
  let reason: ModeReason = 'default';
  for (const [mode, why] of chain) {
    if (mode) {
      picked = mode;
      reason = why;
      break;
    }
  }

  // Capability trumps preference in both directions.
  if (picked === 'fast' && !edge.fast) return { mode: 'ui', reason: 'no-fast-impl' };
  if (picked === 'ui' && isIrreducible(edge)) return { mode: 'fast', reason: 'irreducible' };
  return { mode: picked, reason };
}
```

Precedence, highest first, with the floor above all of it:

| # | Source | Reason code | Where it comes from |
|---|---|---|---|
| 0 | Subject interval | `subject-floor` | `.subject(from, to?)` / `@subject:<state>` — **cannot be lowered** |
| 1 | Call site | `call-site` | `.forceUi(...)` / `.forceFast(...)`, or a `{mode}` phrase in a Gherkin step |
| 2 | Edge tag | `edge-tag` | `@ui:auth` / `@fast:auth` on the Scenario |
| 3 | Scenario tag | `scenario-tag` | `@mode:full` / `@mode:fast` on the Scenario |
| 4 | Feature tag | `feature-tag` | The same tags on the Feature or Rule |
| 5 | Environment | `env-default` | `ITINERARY_MODE=full\|ui\|fast` |
| 6 | Capability | `no-fast-impl` / `irreducible` | The edge declares only one implementation |
| 7 | Nothing said | `default` | fast |

Rows 1–5 are exercised as a table-driven test in `resolve.test.ts` (`describe('precedence')`), and row 0's immunity is asserted directly: with `callSite`, `edgeTags`, `scenario`, and `env` all set to `'fast'`, the subject edge still resolves `['pay', 'ui']`.

**Corollary: `forceUi` on a subject edge is a no-op, not an error.** The floor already holds it at ui, so raising it changes nothing; failing would punish a redundant-but-correct call. `forceFast` on a subject edge is likewise inert — it cannot lower the floor.

### Irreducible Edges

Some state cannot be produced by clicking. "An account with three years of billing history" is not a UI operation at any speed. Such an edge declares `fast()` and no `ui()`:

```ts
// types.ts
/** An edge that declares no ui(): "an account with three years of billing history".
 *  Full mode cannot exercise it, so full mode must REPORT it rather than pretend. */
export function isIrreducible(edge: EdgeSpec): boolean {
  return typeof edge.ui !== 'function';
}
```

Under `ITINERARY_MODE=full`, `resolveMode` returns `{ mode: 'fast', reason: 'irreducible' }` and the plan collects the edge into `Plan.irreducible`. **Full mode that silently skips hops it cannot walk is not full mode**, so `run.ts` reports them into the spec log (§8). Inside the subject, an irreducible edge is a hard error — the message names both fixes: give the edge a `ui()`, or narrow `.subject()`.

## 7. Keeping Fast Mode Honest

Stated plainly: **a fast hop that provisions state production can never produce turns the suite into confident nonsense.** Every green run then proves something about a world the app cannot reach. Four mechanisms hold the line.

| # | Mechanism | What it catches |
|---|---|---|
| a | **Arrival invariants** — every state declares `assert()` | A fast hop that landed in the wrong state, at the boundary rather than three commands later |
| b | **Invariants observe the app's own read surface** | The silent-green case: `fast()` seeds a cart and the `Then` ends up asserting fixture data |
| c | **Nightly `ITINERARY_MODE=full` + the irreducible report** | Drift between a `fast()` seam and the UI path it stands in for |
| d | **`fast()` goes through gated fixture seams ONLY** | Direct DB writes that bypass the app's own validation and invariants |

**(a) Arrival invariants** generalize the `cy.session` `validate` lesson from `jump-to-sut.md`: a stale restored session restores "successfully," the first authenticated request 401s, and the failure surfaces as an unrelated element-not-found three commands later. `validate` moves the failure to the boundary. `StateSpec.assert` does the same for every state, not just the auth one — which is why `validateGraph` refuses a state that declares none.

**(b) Invariants must observe the app's own read surface** — a real API response, or a rendered `data-cy-value` — and should touch at least one value the subject actually reads. This is the mechanism that matters most, and the one most often written wrong. The failure it prevents:

```ts
// WRONG — asserts the fixture against itself. Green forever, proves nothing.
state('cart.filled', {
  entry: '/cart',
  assert: () => {
    expect(seedResult.lines).to.have.length(2);      // the fixture, not the app
  },
});

// RIGHT — the app's own render of the app's own data, and the subtotal is a value
// the payment spec goes on to read.
state('cart.filled', {
  entry: '/cart',
  assert: () => {
    cy.getByCy('cart-line').should('have.length', 2);
    cy.getByCy('cart-subtotal').shouldHaveCyValue(2400);
  },
});
```

If `fast()` seeds a cart whose prices came from a fixture and never reached pricing, the right-hand invariant fails at the cart boundary. The left-hand one passes, and so does the `Then` that later asserts `$24.00` — the whole spec is confident nonsense.

**Invariant authoring rules**, all inherited from `network-and-antiflake.md`:

| Rule | Why |
|---|---|
| `.should`, never `.then` + `expect` | `.then` snapshots once and does not retry — it freezes the race |
| Never conditional | `if ($el.length)` means the invariant does not know what it is checking |
| Never `cy.wait(ms)` | Retrying assertions are the wait |
| Prefer a machine value (`shouldHaveCyValue`) plus one human-visible assertion | The machine value pins the data, the visible one pins the render |

**The cost policy.** Invariants run only after FAST arrivals, plus at the terminal state:

```ts
// run.ts
/**
 * Arrival invariants run after a FAST arrival, and at the terminal state.
 *
 * Not after every ui hop: with testIsolation on, that would be k extra round
 * trips on every test, and a ui edge already asserted its own structural
 * postconditions (index.md — the layer contract). A fast hop asserted nothing,
 * which is exactly why it needs checking.
 */
function shouldAssert(state: StateSpec | undefined, mode: Mode, isTerminal: boolean): boolean {
  if (!state?.assert) return false;
  return mode === 'fast' || isTerminal;
}
```

A fast hop also skipped the navigation the UI would have done, so `run.ts` enters the terminal state at its deep link before checking arrival — `if (resolved.mode === 'fast' && isTerminal && target?.entry) cy.visit(target.entry);`. That is `jump-to-sut.md`'s deep-link entry, made a property of the state rather than a line in every spec.

**(d)** `fast()` bodies call `cy.seed` / `cy.createAccount` / `cy.task` — the three gated seams of `fixture-seams.md`, with their env flag, shared secret, prod refusal, and idempotency keys. A `fast()` that writes the database directly bypasses the app's validation, and the state it produces is exactly the state production cannot produce.

### Rejected: the State-Diff Projection Endpoint

The tempting fix is a read-only endpoint that projects a canonical state summary, called once after a ui traversal and once after a fast one, diffed to prove the two paths agree. Rejected on four counts:

1. **It is a fourth seam** against `fixture-seams.md`'s deliberate three. Each seam is a gated production surface that must be secured, reviewed, and kept out of prod; adding one needs a stronger case than convenience.
2. **It is a second, unowned schema.** The projection describes state in its own vocabulary, drifts from the model it summarizes, and — being asserted only against itself — goes green forever exactly as the fixture-versus-fixture invariant above does.
3. **It is server-side only**, therefore blind to the most likely fast-path bug: deep-linking into a state with client state unhydrated. The server says the cart has two lines; the page renders none, and the endpoint cannot see that.
4. **Its mid-spec reset violates seed-owned cleanup.** Running both traversals in one spec means resetting between them, and `fixture-seams.md` is explicit that cleanup is seed-owned, not teardown-owned — a suite whose correctness depends on an `after()`-shaped step fails after any failure.

The arrival invariant already does this job from the client side, in the app's own read surface, with no new surface area. Nightly full mode covers the residue.

## 8. Observability Is Required, Not Optional

`.run()` collapses N hops into one command sequence. Without a per-hop log naming the edge, the resolved mode, **and why that mode was chosen**, a failure in hop 3 surfaces as a bare timeout and diagnosis is strictly worse than the flat `beforeEach` this replaces. That is a real regression, not a stylistic one, which is why `ModeReason` exists as a type at all.

```ts
// run.ts
function logHop(resolved: ResolvedEdge): void {
  Cypress.log({
    name: 'itinerary',
    displayName: `hop:${resolved.mode}`,
    message: `${resolved.edge.name} — ${resolved.reason}`,
    consoleProps: () => ({
      Edge: resolved.edge.name,
      From: resolved.edge.from,
      To: resolved.edge.to,
      Mode: resolved.mode,
      'Chosen because': resolved.reason,
      'In subject': resolved.inSubject,
    }),
  });
}
```

`runPlan` opens with a route-level log — `describePlan(plan)` renders `anon -> order.placed: auth[fast] -> fill-cart[fast] -> begin-checkout[fast] -> pay[ui*]`, with `*` marking subject edges — and then reports what full mode could not walk:

```ts
// run.ts
  if (plan.irreducible.length) {
    // Full mode that silently skips hops it cannot walk is not full mode.
    cy.log(
      `**itinerary: ${plan.irreducible.length} irreducible hop(s)** — ` +
        `${plan.irreducible.map((e) => e.name).join(', ')} declare no ui() and ran fast`,
    );
  }
```

If a resolved mode has no matching implementation, `run.ts` throws with both names rather than skipping the hop: `` `[itinerary] edge "${resolved.edge.name}" resolved to ${resolved.mode} but declares no ${resolved.mode}()` ``.

## The Same Principle in Playwright

Playwright has no command queue, so the builder-chain hazards of §4 do not arise — but the layer's substance transfers directly.

| Itinerary concept | Playwright form |
|---|---|
| Edge `fast()` | A worker- or test-scoped **fixture** that calls the seam and returns a receipt |
| Edge `ui()` | A plain async function calling the same page objects |
| `cy.session` restore | `storageState` — a saved context snapshot per profile |
| `ITINERARY_MODE` | A **project** per mode in `playwright.config.ts`, sharing specs, differing in the fixture that supplies the prologue |
| `.subject()` | The test body itself, plus a fixture that stops short of it |
| `StateSpec.assert` | A `expect.poll` / web-first assertion at the end of the arrival fixture — **more important here, not less** |

The last row is the one to get right. `jump-to-sut.md` records that Playwright ships **no built-in equivalent of `cy.session`'s `validate`** — `storageState` is loaded blind at context creation, so an expired token restores "successfully" and fails later. The itinerary layer widens that exposure from one hop to every fast hop in the prologue. The arrival invariant is therefore not an optimization in Playwright; it is the only thing standing between a blind restore and a mid-run failure with no useful stack.

```ts
// fixtures.ts — the fast prologue as a fixture, with its arrival invariant
export const test = base.extend<{ cartFilled: void }>({
  cartFilled: async ({ page, request }, use) => {
    await seedScenario(request, 'checkout-baseline');       // gated seam, not a DB write
    await page.goto('/cart');                                // the state's entry
    await expect(page.getByTestId('cart-line')).toHaveCount(2);   // arrival invariant
    await expect(page.getByTestId('cart-subtotal')).toHaveAttribute('data-cy-value', '2400');
    await use();
  },
});
```

## Further Reading

**Cypress** — https://docs.cypress.io

| Doc | Why you would open it |
|---|---|
| `cy.session` | The behavior every `fast()` auth edge is built on, including the `validate` callback the arrival invariant generalizes |
| Custom Commands and Custom Queries | How `fast()` bodies and the seam wrappers get their retrying, chainable shape |
| `Cypress.log` | The exact `consoleProps` contract `logHop` uses; pins what a hop's log entry can carry |
| Retry-ability | Why invariants are `.should` and never `.then` + `expect` |
| Test Isolation | Why invariants run after fast arrivals only — the cost argument in `shouldAssert` assumes isolation is on |
| `cy.intercept` | Arming interception before the action, for edges whose `ui()` crosses the network |
| `cy.task` | The non-HTTP delivery mechanism for a `fast()` seam when exposing an endpoint is unacceptable |

**Playwright** — https://playwright.dev

| Doc | Why you would open it |
|---|---|
| Authentication / `storageState` | The session-reuse analogue, and the reason the arrival invariant matters more there |
| Fixtures | Where a fast prologue lives; worker-scoped vs test-scoped decides how much of the prologue is shared |
| Projects (test configuration) | How `ITINERARY_MODE` becomes a per-mode project over one spec set |

**In-repo exemplars**

| Path | What it shows |
|---|---|
| `Portfolio/shared/cypress-authentik/src/authentik.support.ts` | The existing `cy.loginViaAuthentik` wrapping `cy.session` — the first `fast()` edge in any monorepo suite adopting this layer |
| `Portfolio/WebApps/Eval/codefre.sh/app/frontend/cypress/e2e/README.md` | The only written dual-mode flag precedent in the monorepo; read before inventing a second env-var vocabulary |
| `Portfolio/Apps/AI/NoizuPromptLingo/frontend/cypress` | An existing Cucumber + `data-cy` suite on the house wiring — the realistic target for the Gherkin overlay in `bdd-cucumber-layer.md` |

**Siblings in this directory**: `index.md` (the layer rule and the journey budget), `jump-to-sut.md` (the one-hop version of this idea), `fixture-seams.md` (what `fast()` is allowed to call), `step-libraries.md` (what `ui()` is allowed to call, and the builder chain this layer must not become), `network-and-antiflake.md` (the assertion rules invariants obey), `bdd-cucumber-layer.md` (the Gherkin overlay above this layer).
