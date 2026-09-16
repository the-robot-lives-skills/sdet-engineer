# BDD / Cucumber Layer — The Sentence Carries the Mode

An optional overlay on top of the itinerary layer. Cucumber is already the house standard in this monorepo — `@badeball/cypress-cucumber-preprocessor` + `@bahmutov/cypress-esbuild-preprocessor` are wired into roughly fourteen frontends via each `<app>/app/frontend/cypress.config.ts`. This file does not argue for adopting BDD; it documents how Gherkin and the itinerary layer meet, and how to keep the meeting honest.

The claim in one line: **the Gherkin sentence already carries the mode**, so a reader of a `.feature` sees the intent without knowing the runtime exists.

## The Mapping

Two new layers slot in above `index.md`'s three-layer rule. Everything below `STEPS / REGIONS` is unchanged.

```
  ┌──────────────────────────────────────────────────────────┐
  │  FEATURES         Given a returning shopper with a cart  │  business language
  ├──────────────────────────────────────────────────────────┤
  │  STEP DEFS        Given(/…/, () => itinerary()…run())    │  sentence → call. ROUTING ONLY
  ├──────────────────────────────────────────────────────────┤
  │  ITINERARY        states, edges, ui()/fast(), subject     │  how to reach a state, and how fast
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
| **Features** | Business language, the declarative/imperative choice, mode tags | Selectors, URLs, step implementations, waits | A product behavior change |
| **Step defs** | Sentence → `itinerary()` or step-function routing, mode plumbing, tag parsing | Selectors, `cy.get`, navigation, assertions (except in `Then`) | A phrasing change in a feature file |
| **Itinerary** | States, edges, `ui()`/`fast()` pairs, subject floor, route choice | Business claims, Gherkin vocabulary | A new screen in the prologue |

The blast-radius principle from `step-libraries.md:24-26` extends cleanly: **a phrasing change touches exactly one step definition; a UI change never touches a `.feature` at all.** If renaming a button forces an edit to a feature file, the step definition is doing the command layer's job.

## Gherkin Grammar IS the Mode Grammar

The keywords already mean what the itinerary layer needs them to mean. No new concepts are imported.

| Keyword | What it means in Gherkin | What it means to the itinerary |
|---------|-------------------------|-------------------------------|
| `Background` | Preconditions shared by every scenario in the file | Prologue. Fast-eligible by definition |
| `Given` | The world as it stands before the test acts | Prologue. Fast-eligible unless phrased imperatively |
| `When` | The action under examination | The subject. Walks the UI; the floor cannot be lowered |
| `Then` | The observable outcome | Assertion. Reads the app's own surface, in either mode |
| `And` / `But` | Continuation | Inherits the mode meaning of the keyword above it |

This is why the overlay needs so little machinery: a well-written feature file has *already* declared which hops are setup and which hop is the point. `resolveMode` in `resolve.ts:177` reads that declaration; it does not invent it.

## Surface 1 (Primary): Declarative vs Imperative `Given`

The zero-vocabulary surface, and the one to reach for first. Good Gherkin already distinguishes a claim about the world from a claim about doing, and that distinction is exactly the `fast()` / `ui()` distinction.

| Phrasing | Shape | Reads as | Resolves to |
|----------|-------|----------|-------------|
| `Given a returning shopper with a filled cart` | State-shaped | "I don't care how" | `fast` |
| `Given a returning shopper who fills their cart` | Action-shaped | "I care how" | `ui` |

Two phrasings, **one edge**, its two implementations:

```ts
// cypress/support/graph.ts
edge('authed', 'cart.filled', {
  name: 'fill-cart',
  ui: (ctx) => {
    addToCart('camp-stove');
    addToCart('anodized-mug');
  },
  fast: (ctx) => {
    cy.seed('cart-baseline', { profile: ctx.profile });
  },
  cost: { fast: 1, ui: 40 },
});
```

```ts
// cypress/e2e/step_definitions/shopper.ts
import { Given } from '@badeball/cypress-cucumber-preprocessor';
import { itinerary } from '../../support/itinerary-runtime';

Given('a returning shopper with a filled cart', function () {
  itinerary().as('returning').reach('cart.filled').run();
});

Given('a returning shopper who fills their cart', function () {
  itinerary().as('returning').reach('cart.filled').forceUi('fill-cart').run();
});
```

**The alternate step names ARE the mode selector.** Nothing in the feature file mentions `ui`, `fast`, seeds, or fixtures; a product owner reading the two sentences correctly infers the difference in what is being claimed. For the general case for this distinction — independent of any runtime — see the better-Gherkin guidance in Further Reading.

Capability still trumps preference in both directions (`resolve.ts:213-214`): a declarative `Given` on an edge with no `fast()` resolves to `ui` with reason `no-fast-impl` rather than failing, and the `given-without-fast` lint below is what stops that from being silent.

## Surface 2: The `{mode}` Parameter

When a scenario genuinely needs to say the quiet part out loud, register a Cucumber Expression parameter once and any step may opt in.

```ts
// cypress/support/e2e.ts
import { defineParameterType } from '@badeball/cypress-cucumber-preprocessor';
import { registerModeParameter } from './itinerary-runtime';

registerModeParameter(defineParameterType);
```

The registration itself (`cucumber.ts:33-45`):

```ts
export function registerModeParameter(
  defineParameterType: (definition: {
    name: string;
    regexp: RegExp;
    transformer: (value: string) => unknown;
  }) => void,
): void {
  defineParameterType({
    name: 'mode',
    regexp: /through the UI|via the API/,
    transformer: (value: string): Mode => (value.includes('UI') ? 'ui' : 'fast'),
  });
}
```

`defineParameterType` is passed in rather than imported so the module stays dependency-free and unit-testable. Bind it with an optional group so one step definition serves both the plain and the qualified phrasing:

```ts
Given('a returning shopper with a filled cart( {mode})', function (mode?: Mode) {
  const plan = itinerary().as('returning').reach('cart.filled');
  if (mode === 'ui') plan.forceUi('fill-cart');
  if (mode === 'fast') plan.forceFast('fill-cart');
  plan.run();
});
```

Accepted phrasings:

```gherkin
Given a returning shopper with a filled cart
Given a returning shopper with a filled cart through the UI
Given a returning shopper with a filled cart via the API
```

Use this when the mode is the *point* of the scenario ("the same cart, built both ways, produces the same totals"). Use Surface 1 everywhere else — a feature file peppered with "through the UI" has leaked the runtime into the business language.

## Surface 3: Tags

The escape hatch for run-level and hop-level control, parsed by `parseTags` (`cucumber.ts:63-95`):

| Tag | Scope | Effect |
|-----|-------|--------|
| `@mode:full` / `@mode:ui` | Scenario, or Feature/Rule (inherited) | Every non-subject edge walks the UI |
| `@mode:fast` | Scenario, or Feature/Rule (inherited) | Every prologue edge fast-forwards where a `fast()` exists |
| `@ui:<edge>` | Scenario | Raise one named hop to `ui` |
| `@fast:<edge>` | Scenario | Lower one named hop to `fast` (never reaches subject edges) |
| `@subject:<state>` | Scenario | Declare the subject start, overriding grammar inference |
| `@subject:<from>..<to>` | Scenario | Declare a bounded subject interval |

```ts
const MODE_TAG = /^@mode:(full|ui|fast)$/;
const EDGE_TAG = /^@(ui|fast):(.+)$/;
const SUBJECT_TAG = /^@subject:(.+)$/;

export function parseTags(scenarioTags: string[], featureTags: string[] = []): ParsedTags {
  const edgeTags: Partial<Record<EdgeName, Mode>> = {};
  let scenario: Mode | undefined;
  let feature: Mode | undefined;
  let subject: Subject | undefined;

  const readModeTag = (tag: string): Mode | undefined => {
    const m = MODE_TAG.exec(tag);
    if (!m) return undefined;
    return m[1] === 'fast' ? 'fast' : 'ui';
  };

  for (const tag of featureTags) {
    feature = readModeTag(tag) ?? feature;
  }
  // …scenario tags, edge tags, and @subject parsed in the same pass
  return { overrides: { edgeTags, scenario, feature }, subject };
}
```

Note the naming detail in `graph.ts` — `EdgeOptions.name` exists precisely so `@ui:auth` reads better than `@ui:anon->authed`. Name every edge you intend to address from a tag.

**Precedence**, high to low, matching the lattice the itinerary layer already enforces in `resolve.ts:194-200`:

| Rank | Source | `ModeReason` |
|------|--------|-------------|
| — | Subject interval | `subject-floor` — above all overrides, non-negotiable |
| 1 | `{mode}` phrase / `.forceUi()` / `.forceFast()` | `call-site` |
| 2 | `@ui:<edge>` / `@fast:<edge>` | `edge-tag` |
| 3 | `@mode:*` on the Scenario | `scenario-tag` |
| 4 | `@mode:*` on the Feature or Rule | `feature-tag` |
| 5 | `ITINERARY_MODE` | `env-default` |
| 6 | nothing said | `default` → `fast` |

Capability overrides the result of the whole chain: `no-fast-impl` forces `ui`, `irreducible` forces `fast`. Every choice is logged with its reason so a hop-3 failure is diagnosable instead of a bare timeout.

Wire the tags into the run through a Before hook:

```ts
// cypress/support/e2e.ts
import { Before } from '@badeball/cypress-cucumber-preprocessor';
import { parseTags } from './itinerary-runtime';

Before(function () {
  const tags = (this.test?.tags ?? []).map((t: { name: string }) => t.name);
  Cypress.env('itineraryOverrides', parseTags(tags).overrides);
});
```

## Subject Inference Is a DEFAULT, Not a Rule

The obvious rule — "the first `When` marks the subject" — fails in the dangerous direction. Consider a scenario whose subject genuinely *is* add-to-cart, written the way people naturally write it:

```gherkin
Scenario: adding a second unit updates the line quantity
  Given I have added a stove to my cart
  When I add another stove
  Then the stove line shows a quantity of 2
```

The `Given` binds to `fill-cart`. Inference says the subject starts at the `When`. So the very edge under test is fast-forwarded through a seed, the assertion reads seeded data the UI never produced, and **the scenario passes green while testing nothing.** That is the failure this section exists to prevent.

So: grammar supplies a default, `@subject:<state>` overrides it, and two lints turn the dangerous shapes into errors.

```ts
export function inferSubject(steps: BoundStep[], graph: Graph = defaultGraph): Subject | undefined {
  const firstWhenWithEdge = steps.find((s) => s.keyword === 'When' && s.edge);
  if (!firstWhenWithEdge?.edge) return undefined;
  const edge = graph.byName.get(firstWhenWithEdge.edge);
  if (!edge) throw new GraphError(`step "${firstWhenWithEdge.text}" names unknown edge "${firstWhenWithEdge.edge}"`);
  return { from: edge.from };
}
```

### The Two Lints

`lintSteps` (`cucumber.ts:143-179`) walks the bound steps and returns problems; `assertNoLintProblems(problems, strict)` throws by default.

| Rule | Trigger | Why it is an error |
|------|---------|-------------------|
| `given-without-fast` | A `Given` routes to an edge with no `fast()` | The declarative phrasing promised "I don't care how", but the hop can only be walked. The scenario silently pays full UI cost on every run |
| `when-in-prologue` | A `When` routes to an edge that falls before the inferred subject | The system under test is about to be fast-forwarded. This is the silent-green failure |

```ts
if (step.keyword === 'Given' && !edge.fast) {
  problems.push({
    step,
    rule: 'given-without-fast',
    message:
      `Given "${step.text}" routes to edge "${edge.name}", which declares no fast(). ` +
      `It will walk the UI on every run. Add a fast() implementation, or rephrase the ` +
      `step imperatively so the cost is visible to the reader.`,
  });
}

if (step.keyword === 'When' && subjectStart && edge.to !== subjectStart && !isInSubjectSpan(edge.from, subjectStart, graph)) {
  problems.push({
    step,
    rule: 'when-in-prologue',
    message:
      `When "${step.text}" routes to edge "${edge.name}", which falls before the subject ` +
      `(${subjectStart}). The system under test would be fast-forwarded. Tag the scenario ` +
      `@subject:${edge.from} to say what it is actually about.`,
  });
}
```

**`when-in-prologue` must never be downgraded to a warning.** `given-without-fast` costs seconds; `when-in-prologue` costs the truth of the result. Run both strict in CI:

```ts
Before(function () {
  const parsed = parseTags(tagNames(this));
  const steps = boundSteps(this);                       // your Gherkin-document adapter
  const subject = parsed.subject ?? inferSubject(steps);
  assertNoLintProblems(lintSteps(steps, subject));      // strict = true by default
});
```

The fix for `when-in-prologue` is always the same and always cheap: add `@subject:<state>` so the scenario says what it is actually about.

```gherkin
@subject:cart.filled
Scenario: adding a second unit updates the line quantity
  Given I have added a stove to my cart
  When I add another stove
  Then the stove line shows a quantity of 2
```

### The Benign Failure, for Contrast

`When I log in` used as a prologue idiom — the scenario is about the dashboard, not authentication — trips `when-in-prologue` too, and there the cost of being wrong is only a forgone optimization: the login hop walks the UI when it could have been seeded. That is why the fix is a tag rather than a rewrite. The lint cannot distinguish the two cases; a human reading the message can, in one glance, and the tag records the answer permanently.

## Step-Definition Discipline

`Given` and `Background` step definitions are a **routing layer only**.

| A `Given`/`Background` step def may | It may never |
|-----------------------------------|--------------|
| Call `itinerary()…run()` | Contain a selector string |
| Call a named step function (`addToCart`) | Call `cy.get`, `cy.contains`, `cy.getByCy` |
| Pass a resolved `Mode` through to `.forceUi()` / `.forceFast()` | Assert anything |
| Read scenario tags via `parseTags` | `cy.visit` a hard-coded URL — that belongs to a state's `entry` |

**`Then` steps assert by definition and are explicitly exempt from the no-assertions rule.** They are the spec layer of `index.md`'s table wearing Gherkin clothes: business outcome assertions, reading the app's own surface. They still may not hold selectors — those come from commands.

```ts
// GOOD — routes, and nothing else
Given('a returning shopper with a filled cart', function () {
  itinerary().as('returning').reach('cart.filled').run();
});

// GOOD — Then asserts, through the command vocabulary
Then('the stove line shows a quantity of {int}', function (qty: number) {
  cy.getByCyId('cart-line', 'camp-stove').shouldHaveCyValue(qty);
});

// REJECT — a step definition reaching for a selector
Given('a returning shopper with a filled cart', function () {
  cy.visit('/products');
  cy.get('.product-card:first-child .btn-add').click();   // selector + navigation, both misplaced
});
```

The blast-radius test: rename the add-to-cart button and count the files you edit. Correct architecture says one — the command layer. If the answer includes a `.feature` file, the discipline has already broken.

## Wiring

Consistent with what the portfolio frontends already run (`Portfolio/Apps/AI/NoizuPromptLingo/frontend/cypress.config.ts`):

```ts
// cypress.config.ts
import { defineConfig } from "cypress";
import createBundler from "@bahmutov/cypress-esbuild-preprocessor";
import { addCucumberPreprocessorPlugin } from "@badeball/cypress-cucumber-preprocessor";
import { createEsbuildPlugin } from "@badeball/cypress-cucumber-preprocessor/esbuild";

export default defineConfig({
  e2e: {
    specPattern: "cypress/e2e/features/**/*.feature",
    async setupNodeEvents(on, config) {
      // Parses .feature files, wires tag filtering (Cypress.env("tags") is a tag expression).
      await addCucumberPreprocessorPlugin(on, config);
      // Bundle .feature + .ts via esbuild (no typecheck; run `tsc --noEmit` separately).
      on(
        "file:preprocessor",
        createBundler({ plugins: [createEsbuildPlugin(config)] })
      );
      return config;
    },
  },
});
```

Step-definition resolution lives in `package.json`, not the Cypress config:

```json
{
  "cypress-cucumber-preprocessor": {
    "stepDefinitions": [
      "cypress/e2e/step_definitions/**/*.{ts,js}"
    ],
    "filterSpecs": true
  }
}
```

`filterSpecs: true` skips whole spec files whose tags cannot match, rather than loading them and skipping scenarios — the difference is real on a 51-file suite.

Tag-filtered scripts, with the itinerary mode threaded through `Cypress.env` (read by `envMode()` in `builder.ts:16-23`, which accepts `full`, `ui`, or `fast`):

```json
{
  "scripts": {
    "cy:run":        "cypress run --e2e",
    "cy:run:full":   "cypress run --e2e --env ITINERARY_MODE=full",
    "cy:run:smoke":  "cypress run --e2e --env tags=@smoke",
    "cy:run:nofast": "cypress run --e2e --env tags='not @mode:fast'",
    "typecheck":     "tsc --noEmit"
  }
}
```

The nightly job runs `cy:run:full` — everything the graph can walk, walks — and the PR gate runs the default fast path. The `irreducible` list on each `Plan` (`resolve.ts:60`) is what keeps the nightly honest: full mode reports the hops it could not exercise instead of pretending it did.

## Scenario Outlines vs OATS

An `Examples` table is the right tool when the rows are *few, named, and individually meaningful* — each one a case a stakeholder would recognize.

```gherkin
Scenario Outline: declined payments surface the issuer reason
  Given a returning shopper with a filled cart
  When they pay with a <card> card
  Then the checkout shows "<message>"

  Examples:
    | card       | message                       |
    | expired    | This card has expired         |
    | no-funds   | Insufficient funds            |
    | fraud-hold | Contact your card issuer      |
```

Three rows, three named business outcomes, one seam. Correct.

It becomes the wrong tool the moment the table is a cross-product rather than a list of cases. Four payment methods × three shipping tiers × two currencies × two account states = 48 rows, and the feature file is now a combinatorics engine masquerading as documentation — nobody reads it, and it consumes 48 × the slowest layer in the suite.

| Signal | Use an `Examples` table | Use a pairwise matrix |
|--------|------------------------|----------------------|
| Row count | ≲ 6, each hand-picked | Generated from factor levels |
| Naming | Every row has a business name | Rows are combinations, not cases |
| Origin | Enumerated by a stakeholder | Derived from a factor list |
| What breaks a row | A behavior change | An added factor level, silently ×N |

When the second column wins, generate the cases with an orthogonal array and drive them from a single data-driven scenario or a plain spec — see [../combinatorial-testing-oats.md](../combinatorial-testing-oats.md). Keep the two or three rows a stakeholder actually asked about in the feature file, and push the coverage matrix down a tier where it costs milliseconds.

## Anti-Patterns

| Anti-pattern | Example | Why it fails | Fix |
|-------------|---------|-------------|-----|
| **UI verbs in feature files** | `Given I click the "Add" button` | Couples business language to the DOM; a redesign edits `.feature` files | Name the outcome: `Given a filled cart` |
| **Shared mutable World state** | `this.orderId` set in a `Given`, read three steps later | Order-dependent, invisible in the feature file, and a `Thunk` in the itinerary layer already solves the real need (`types.ts:48`) | Pass values through the sentence, or `itinerary().set(key, () => …)` |
| **Conjunction steps** | `Given a shopper and a filled cart and a saved card` | Three step definitions' worth of work in one, unreusable, and the lints cannot attribute a problem to a hop | Three `Given`/`And` steps, one edge each |
| **Incidental detail** | `Given a shopper with email "u+7@test.example" and id 41221` | The reader cannot tell which values matter; every one becomes a maintenance surface | Name the profile: `Given a returning shopper` |
| **Step defs reaching for selectors** | `cy.get('.cart-drawer')` in a `Given` | Collapses three layers into one; blast radius becomes the whole suite | Route to a step function or an itinerary edge |
| **Mode words as business language** | `Given a filled cart via the API` on every scenario | Surface 2 used where Surface 1 belongs; the runtime has leaked upward | Two phrasings, one edge (Surface 1) |

## When Cucumber Is NOT Worth It

Be honest about the cost. Gherkin buys one thing: **a test artifact a non-technical stakeholder can read and correct.** If nobody outside engineering ever opens a `.feature` file, you have paid for an indirection layer and received nothing — every scenario now costs a sentence, a step definition, and a regex that binds them, and every failure is read through one more hop.

A plain Cypress spec with well-named step functions reads nearly as well. `index.md:52` already sets the bar — *"a spec that reads like an English sentence about the product is correctly layered"* — and functions clear it:

```ts
it('adding a second unit updates the line quantity', () => {
  itinerary().as('returning').reach('cart.filled').subject('cart.filled').run();
  addToCart('camp-stove');
  cy.getByCyId('cart-line', 'camp-stove').shouldHaveCyValue(2);
});
```

**The itinerary layer works fine without Gherkin.** `.subject()`, `.forceUi()`, and `ITINERARY_MODE` cover everything the three surfaces cover; the surfaces exist only so that feature-file readers get the same expressiveness without learning an API.

| Skip the overlay when | Adopt it when |
|----------------------|--------------|
| No non-engineer reads or writes features | Product, QA, or compliance reviews scenarios as the spec of record |
| The team writes features *after* the code, to satisfy a mandate | Scenarios are written before implementation and drive it |
| Scenarios are one-to-one with specs and nobody reruns them by tag | Tag-based selection (`@smoke`, `@real`, `@mode:full`) drives real CI tiers |
| The suite is under ~20 specs | The suite is large enough that domain-foldered features aid navigation |
| You need a fast start | An adjacent team already runs it and vocabulary should be shared |

If you skip it, skip it wholesale — a half-Cucumber suite is the worst of both, with two ways to express every precondition and lints that only cover one of them.

## Further Reading

**Upstream — the preprocessors this overlay sits on**

| Source | Why you would open it |
|--------|----------------------|
| [`@badeball/cypress-cucumber-preprocessor`](https://github.com/badeball/cypress-cucumber-preprocessor) | The `docs/` directory is the authority on tag expressions, `stepDefinitions` resolution paths, `filterSpecs`, and every config key. Read it before inventing a convention — most of what you want already has a documented setting |
| [`@bahmutov/cypress-esbuild-preprocessor`](https://github.com/bahmutov/cypress-esbuild-preprocessor) | Bundling behavior, plugin ordering, and why type errors surface at `tsc --noEmit` rather than at run time |
| [Cucumber Expressions](https://github.com/cucumber/cucumber-expressions) | `defineParameterType`, the optional-group syntax `( {mode})` used in Surface 2, and the precedence rules when two expressions could match one sentence |

**Upstream — the language**

| Source | Why you would open it |
|--------|----------------------|
| [Gherkin reference](https://cucumber.io/docs/gherkin/) | Keyword semantics, `Rule`, `Background`, `Scenario Outline`, doc strings, data tables. Settles arguments about what `And` inherits |
| [Better Gherkin](https://cucumber.io/docs/bdd/better-gherkin/) | The general declarative-vs-imperative guidance Surface 1 is built on, independent of any runtime. The single most useful page for anyone writing feature files |

**In-repo exemplars**

| Path | What to take from it |
|------|---------------------|
| `Portfolio/Apps/AI/NoizuPromptLingo/frontend/cypress` | A representative wiring against a single app: preprocessors configured in `frontend/cypress.config.ts`, features under `cypress/e2e/features/<domain>/`, step definitions under `cypress/e2e/step_definitions/`, and a per-domain fixture tree |
| `Portfolio/WebApps/Developer/therobotdrafts.com/app/frontend` | A smaller feature set on the same wiring — useful as the minimum viable shape |

**Sibling layers**

> For the states, edges, and mode resolution this overlay drives, see [itinerary-layer.md](itinerary-layer.md).
> For the step functions a step definition routes to, see [step-libraries.md](step-libraries.md).
> For the `fast()` implementations behind every declarative `Given`, see [fixture-seams.md](fixture-seams.md).
> For turning an Examples explosion into a pairwise matrix, see [../combinatorial-testing-oats.md](../combinatorial-testing-oats.md).
