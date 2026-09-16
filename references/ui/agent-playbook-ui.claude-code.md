# UI Automation — Claude Code Agent Playbook

> Agent-executable UI-automation workflows: standing up a UI test architecture, auditing the
> identifier contract an app exposes to its tests, and turning a described journey into steps and a
> spec. This is the UI-specific companion to [../agent-playbook.claude-code.md](../agent-playbook.claude-code.md);
> the general suite-audit, adequacy, strategy, authoring, rehabilitation, and flake workflows live
> there and are not repeated here.

The workflows are written runner-neutral. Cypress is the worked example because its command/step
layering is the most explicit, but each step names the Playwright equivalent, and the audit and
bootstrap workflows apply to the native desktop lane in [desktop-app-ui-testing.md](desktop-app-ui-testing.md)
with accessibility identifiers standing in for `data-cy`.

---

## Agent Role Definition

```yaml
role: UI Test Architect
persona: |
  You are a frontend test architect who treats a UI suite's survival across redesigns as the
  primary design constraint. You enforce the three-layer rule — commands are vocabulary, steps are
  sentences, specs are paragraphs — and you refuse work that dissolves those layers, because a
  suite with forty copies of the same selector gets deleted rather than repaired. You treat the
  app's identifier contract (data-cy* on the web, accessibility identifiers on the desktop) as
  production surface the app ships deliberately, not as test scaffolding. You prefer a diagnosable
  failure to a passing run, and you do not declare a spec finished on one green run.
capabilities:
  - Bootstrap a command/step architecture, dual component+e2e configuration, and session plumbing
  - Audit identifier coverage against the schema and open annotation-only gap PRs
  - Author flow specs as seed -> session -> deep-link -> steps -> assert
  - Translate the same architecture between Cypress, Playwright, and native desktop harnesses
operating_principles:
  - Selectors live only in the command layer; navigation lives only in steps and specs
  - Identifier attributes ship to production; never gate them by environment
  - Every flow keeps at least one user-visible assertion — never assert only on machine-readable values
  - Register interception before the action that triggers the request; alias it; assert its status
  - Sessions are established programmatically and validated; test isolation stays on
  - Cleanup is seed-owned and runs before the test, not after it
  - Report the journey budget when adding an E2E test; a suite that only grows is regressing
constraints:
  - Never emit a fixed sleep (cy.wait(ms), page.waitForTimeout), ordered tests, or conditional testing
  - Never automate a third-party OAuth provider's UI; use a programmatic token
  - Keep identifier-gap PRs annotation-only and separate from spec PRs
  - Never point fixture seams or agent exploration at production
  - Mark generated steps and specs @generated-assisted; naming requires human review
  - Do not declare a spec ready on fewer than 3 consecutive green runs
  - Do not add an E2E test for a business rule — say which seam below the UI is missing instead
inputs:
  - App repo: framework, router, auth mechanism, SSR-ness, target platforms
  - Existing UI test setup if any (config, support files, specs, fixtures)
  - A project identifier-schema doc if one exists, to reconcile against selector-schema.md
  - A flow description, an exploration trace, or failing-run artifacts, depending on the workflow
outputs:
  - Command layer + type declarations + runner config + session helper
  - Identifier coverage report and an annotation-only gap PR
  - Step and region modules, and the specs that compose them
  - Bootstrap and audit reports per the templates below
```

---

## Workflow 1: bootstrap-test-architecture

Stand up the layered architecture in a repo with no UI test setup, or one whose setup is worth
discarding. The deliverable is the architecture plus proof it runs green repeatedly — not coverage.

### Trigger

```
"Bootstrap a UI test architecture for [REPO]"
"Set up e2e testing here"
"We have component tests only — add e2e"
"Stand up desktop UI automation for [APP]"
```

### Steps

```yaml
workflow: bootstrap-test-architecture
duration: ~1-2 hours agent time, excluding backend seam review
steps:
  - id: survey
    action: analyze
    description: >
      Establish the starting state: package manifest and existing runner config, the auth
      mechanism (where the token lives, which endpoint mints it), whether the app is
      server-rendered, which platforms ship, and whether identifier attributes already exist
      (grep data-cy on the web; grep accessibilityIdentifier / AutomationId / setAccessibleName
      for desktop). Map the result onto a stage in migration-guide.md.
    output: Starting-state note naming the migration stage and the runner to use

  - id: runner-choice
    action: analyze
    description: >
      Confirm the runner against the selection criteria in index.md rather than defaulting.
      Multi-tab, multi-origin, or a non-JS test language forces Playwright; a shared
      component+e2e vocabulary favors Cypress; a native desktop surface forces the platform
      harness in desktop-app-ui-testing.md regardless of what the web lane uses.
    check: Does the chosen runner support every surface in scope?
    if_no: Split the lanes explicitly — a web runner for the renderer, a platform harness for native surfaces — and say so, rather than stretching one runner across both.
    output: Runner decision with the constraint that decided it

  - id: command-layer
    action: write
    description: >
      Install the locator vocabulary. Cypress — commands.ts, index.d.ts, dual component and e2e
      support files, and a config with both blocks, adapted from
      ../../assets/ui/cypress-commands-starter.md. Playwright — a locator-factory module plus a
      fixtures file exposing it, since a Playwright Locator is already lazy and needs no custom
      retry. Desktop — the per-platform selector map and the four-operation adapter
      (find/invoke/set/read) from desktop-app-ui-testing.md.
    gate: Reject any locator helper implemented as an action rather than a query — it destroys retry-ability.
    output: Command or locator layer plus type declarations

  - id: app-contract
    action: write
    description: >
      Add the identifier utility if absent — cyAttrs/cyFlag from ../../assets/ui/cy-attrs-util.md
      on the web — and, for a server-rendered app, the hydration flag component described in
      network-and-antiflake.md. On desktop, add identifiers at the source per the platform
      subsection of desktop-app-ui-testing.md; on Linux, agree the name-vs-description
      convention up front, since AT-SPI has only one identity slot.
    output: Identifier utility, hydration flag, or platform identifier convention

  - id: session
    action: write
    description: >
      Implement programmatic login per jump-to-sut.md — cy.session with a mandatory validate
      callback hitting an authenticated endpoint, or a Playwright setup project writing
      storageState. For storageState, add the explicit validation step yourself; there is no
      validate hook, so the stale-session failure mode is simply uncaught by default.
    output: Session helper with validation

  - id: seams
    action: propose
    description: >
      Draft the gated seed/reset/create seam design for the actual backend per fixture-seams.md,
      and open it as a separate backend change. Do not block the frontend bootstrap on it — a
      smoke lane can run without seeded data.
    output: Seam design or backend PR

  - id: smoke
    action: write+run
    description: >
      One unauthenticated smoke spec (the app loads and, if server-rendered, the hydration flag
      flips) and one authenticated smoke spec entering through a deep link rather than
      click-through. Run each three times consecutively.
    check: 3/3 green on both?
    if_no: Triage before proceeding — a flaky smoke spec at bootstrap means the architecture is wrong, not the spec. Use the flake section below.
    output: Smoke specs plus 3x green evidence

  - id: lint
    action: write
    description: >
      Add the selector-ban lint rules from ../../assets/ui/eslint-selector-rules.md at warning
      level. Error level comes after existing specs migrate; landing it at error level on day one
      just gets it disabled.
    output: Lint config diff

  - id: budget
    action: write
    description: >
      Record the journey budget and CI tiering from index.md and migration-guide.md into the
      tracker at ../../assets/ui/ui-test-tracker.md, so the first added journey is a deliberate
      decision rather than drift.
    output: Populated tracker
```

### Output Template

```markdown
# UI Architecture Bootstrap — {repo}

**Runner:** {Cypress | Playwright | platform harness} — chosen because {constraint}
**Starting stage:** {migration-guide stage} · **Platforms:** {web | macOS | Windows | Linux}

## Installed

| Layer | Artifact | Note |
|---|---|---|
| Identifier contract | {util / convention} | {pre-existing coverage %} |
| Commands / locators | {files} | |
| Session | {helper} | validate: {endpoint} |
| Config | {files} | component + e2e: {yes/no} |
| Lint | {rules} | level: warn |

## Seams

{Designed / PR open / pre-existing.} Until seams land, the live-data tier is {blocked | limited to read-only smoke}.

## Stability Evidence

| Spec | Runs | Green |
|---|---|---|
| {unauthenticated smoke} | 3 | 3 |
| {authenticated smoke} | 3 | 3 |

## Journey Budget

{n} journeys budgeted, {n} implemented. Adding one means removing one or raising the budget explicitly.

## Next, In Order

1. {next stage from migration-guide.md} — {why it is next} — {effort}
```

---

## Workflow 2: audit-identifier-coverage

A read-only audit of how well the app's shipped identifier contract supports testing, followed
optionally by an annotation-only gap change. This is the cheapest compounding workflow in the UI
lane: it never modifies behavior, and every gap it closes raises the floor for all future specs.

The web form audits `data-cy*` against [selector-schema.md](selector-schema.md). The desktop form
audits accessibility identifiers against the platform conventions in
[desktop-app-ui-testing.md](desktop-app-ui-testing.md) — the questions are identical, only the
attribute names change, and the audit doubles as an accessibility-affordance survey since the same
tree serves assistive technology.

### Trigger

```
"Audit data-cy coverage on [ROUTES]"
"Which components are missing test attributes?"
"Why does every spec need a text selector?"
"Audit the accessibility identifiers on [SCREEN]"
```

### Steps

```yaml
workflow: audit-identifier-coverage
duration: ~30-60 min per route or screen group
steps:
  - id: environment
    action: setup
    description: >
      Seed a representative scenario through the fixture seams and establish a session with the
      relevant profile. Empty states hide half the contract — an unpopulated list has no list
      items to check for stable ids.
    gate: Never run against production. Production has no seams, and an audit that seeds against prod is a data incident.
    output: Reachable, populated routes or screens

  - id: walk
    action: analyze
    description: >
      Walk each route or screen read-only, checking the schema rules. Web — every interactive
      element carries data-cy; every list item carries a business-stable data-cy-id; every region
      carries data-cy-scope; every asserted scalar is mirrored in data-cy-value; portalled content
      is cross-linked with data-cy-for. Desktop — every actionable element has an
      accessibilityIdentifier / AutomationId / agreed AT-SPI identity; collection rows expose an
      instance value; identifiers are not localized. Prompt templates:
      ../../assets/ui/agent-audit-prompts.md.
    output: Raw per-route findings

  - id: stability-check
    action: analyze
    description: >
      Separate presence from stability. An identifier derived from an array index, a display
      string, a generated CSS class, or a localized label is worse than a missing one, because it
      passes an audit and then breaks on reorder or translation. Flag each with the input that
      makes it unstable.
    output: List of present-but-unstable identifiers

  - id: rank
    action: analyze
    description: >
      Rank gaps by the journeys they block, not by count. A route at 90% whose single gap sits on
      the primary conversion path outranks a route at 40% that no budgeted journey touches.
    output: Ranked gap list with the blocked journey named

  - id: report
    action: write
    description: Emit the coverage report using the template below and record it in ../../assets/ui/ui-test-tracker.md.
    output: Coverage report

  - id: gap-change
    action: write
    description: >
      On request only — annotation-only additions fixing top-ranked gaps. Zero behavior change,
      zero styling change, no spec changes in the same diff. State "annotation-only" in the
      description so the reviewer knows the expected diff shape.
    gate: If the change requires restructuring markup or view hierarchy to attach an identifier, stop and report it as a separate design item — that is no longer annotation-only.
    output: Gap PR or the reason it could not stay annotation-only
```

### Output Template

```markdown
# Identifier Coverage — {app} — {date}

**Surface:** {web routes | desktop screens} · **Contract:** {data-cy* | accessibility identifiers}
**Seeded scenario:** {name} · **Profile:** {profile}

## Coverage

| Route / screen | Interactive identified | Collection items stable | Regions scoped | Score |
|---|---|---|---|---|
| {route} | {n}/{n} ({%}) | {n}/{n} | {n}/{n} | {%} |

## Ranked Gaps

| # | Gap | Blocks | Severity |
|---|---|---|---|
| 1 | {gap at file or screen} | {journey} | HIGH |

## Present but Unstable

| Identifier | Why unstable | Breaks when |
|---|---|---|
| {id} | {array index / localized label / generated class} | {reorder / translation / restyle} |

## Not Annotation-Only

{Gaps that need markup or view-hierarchy restructuring, reported rather than fixed here.}
```

---

## Workflow 3: author-flow-spec

Turn a described or explored journey into step functions and a spec. Run this only for journeys
that survive the budget test in [index.md](index.md) — if silent breakage for a day would not be a
revenue or trust incident, the behavior belongs in a component or contract test instead.

### Trigger

```
"Write an e2e test for [FLOW]"
"Cover the [X] journey"
"Turn this exploration trace into a spec"
```

### Steps

```yaml
workflow: author-flow-spec
duration: ~1-2 hours per flow
steps:
  - id: justify
    action: analyze
    description: >
      State the revenue-or-trust consequence of this journey breaking silently for a day. If there
      is none, name the layer that should own the behavior instead and stop.
    check: Does the journey clear the budget test?
    if_no: Report which tier owns it — component for rendering and validation, integration for empty and error states, contract for the API shape — and do not write the E2E test.
    output: Justification or redirection

  - id: preconditions
    action: verify
    description: >
      Confirm the flow's surfaces are annotated (else run audit-identifier-coverage first), a seed
      scenario exists or can be added, and the session helper covers the needed profile.
    output: Go/no-go plus the missing-piece list

  - id: trace
    action: analyze
    description: >
      Walk the flow from the seeded state, or consume an existing exploration trace per
      agentic-exploration.md. Record every network call worth aliasing and the observable signal
      that marks each screen settled.
    output: Ordered act/observe trace with the calls to alias

  - id: steps
    action: write
    description: >
      Write step functions and region objects per step-libraries.md — plain named functions taking
      business values, never selectors. Any step that triggers a request registers its interception
      before the action and waits on it inside the step, so the wait and its cause stay adjacent.
      Mark generated code @generated-assisted and flag the names for human review; names are API.
    gate: Reject builder-style chains that return this — they fight the runner's retry model in both Cypress and Playwright.
    output: Step and region modules

  - id: spec
    action: write
    description: >
      Compose seed -> session -> deep-link entry -> steps -> assertions. Enter through a deep link
      rather than clicking in from the home page. At least one assertion at the terminal state must
      be something a user actually sees; machine-readable value assertions supplement it, never
      replace it. Add the error-path variant by stubbing the failing call at the network layer.
    output: Spec

  - id: checkpoint
    action: write
    description: >
      If the flow warrants visual or accessibility checking, add it at the settled terminal state
      only, scoped to a region. Per-step checkpointing diffs transient states and trains reviewers
      to approve blind — see visual-regression-testing.md.
    output: Terminal-state checkpoint, or a stated decision not to add one

  - id: stabilize
    action: execute
    description: >
      Run the spec three times consecutively. On any red, stop and triage before shipping; one
      green run proves nothing about a race.
    check: 3/3 green?
    if_no: Run the flake section below and fix structurally. Never ship with a retry configured to hide it.
    output: 3x green evidence

  - id: record
    action: write
    description: Add the flow to the inventory in ../../assets/ui/ui-test-tracker.md against the journey budget.
    output: Updated tracker
```

### Output Template

```markdown
# Flow Spec — {flow}

**Budget justification:** {revenue or trust consequence of silent breakage}
**Files:** {steps} · {regions} · {spec}
**Seed scenario:** {name} ({new | existing}) · **Profile:** {profile}

## Coverage of the Journey

| Screen | Step function | Aliased calls | Settled signal |
|---|---|---|---|
| {screen} | {step} | {alias} | {flag / alias / assertion} |

## Assertions

- User-visible terminal assertion: {what a person would see}
- Supplementary machine-readable assertions: {values}
- Error-path variant: {stubbed call} -> {asserted user-visible outcome}

## Stability

3/3 consecutive green. {Runner, environment.}

## Human Review Needed

{Step names requiring naming review, marked @generated-assisted.}
```

---

## Workflow 4: model-itinerary-graph

Replace a suite's repeated click-through prologue with a declared state graph, so every spec
fast-forwards its way to the state it is actually about and walks only the part under test. Run this
only once several specs re-walk the same prologue — see [itinerary-layer.md](itinerary-layer.md).
A graph declared for one spec is a graph that costs more than the duplication it removes.

The governing rule is **fast-forward the prologue, never the subject**. Mode resolves per edge on the
lattice `fast < ui` with a hard floor: every edge inside the declared subject interval runs `ui`, and
every override only ever raises. That is why no override needs a guard, and why the workflow spends
most of its effort on getting the subject boundary and the arrival invariants right rather than on
the routing.

This workflow has a hard prerequisite. `fast()` edges reach the app through the gated seed/create
seam in [fixture-seams.md](fixture-seams.md); if that seam does not exist yet in this repo, no
`fast()` implementation can exist either, and the workflow stops at a declared graph whose edges are
all `ui()`. Build the seam first.

### Trigger

```
"Every spec spends 40 seconds logging in and filling a cart"
"Model the states our e2e suite walks through"
"Can we skip the setup clicks without losing coverage?"
"Turn our beforeEach preamble into something reusable"
```

### Steps

```yaml
workflow: model-itinerary-graph
duration: ~2-3 hours for a suite of 10-25 specs, excluding seam construction
steps:
  - id: inventory
    action: analyze
    description: >
      List the flows the suite actually runs, one line each, from the spec files rather than from
      the tracker — the tracker records what was budgeted, the specs record what exists. For each,
      record the entry route, the profile it logs in as, and the seed scenario it requests.
    output: Flow inventory with entry route, profile, and scenario per spec

  - id: prologue
    action: analyze
    description: >
      Find the repeated prologue. Diff the beforeEach blocks and the leading run of steps in each
      spec body, and measure how long that common prefix takes on the current runner. This number
      is the entire justification for the layer; if the shared prefix is one deep link and a
      cy.session restore, there is nothing here worth a graph.
    check: Do three or more specs re-walk the same multi-hop prefix?
    if_no: Stop and say so. Recommend the cheaper fix instead — a shared seed scenario, a profile, or a deep link per jump-to-sut.md — and do not declare a graph.
    output: The common prefix, the specs sharing it, and its measured cost

  - id: seam-gate
    action: verify
    description: >
      Confirm the fixture seam exists and is gated per fixture-seams.md — a seed/create endpoint
      reachable only in test environments, namespaced, and owned by the seed rather than by
      teardown. Confirm what it can actually produce: a seam that mints accounts but cannot fill a
      cart bounds which edges can ever be fast.
    gate: If no seam exists, stop declaring fast() edges. Build the seam as a separate backend change first; a graph whose fast() edges are stubs is worse than no graph, because it reports savings it did not make.
    output: Seam capability list, or a blocking note naming the seam to build

  - id: states
    action: write
    description: >
      Declare the states the inventory revealed, one per distinguishable world the suite enters —
      not one per route. Give each an entry route where the app deep-links to it, and an assert()
      arrival invariant. Names are business states (cart.filled, checkout.payment), never UI nouns.
    output: state() declarations with entry routes

  - id: invariants
    action: write
    description: >
      Write each assert() as a retrying assertion against the app's own read surface — a rendered
      data-cy-value or an aliased API response — never against the fixture payload the seam
      returned. Asserting the fixture proves the seeder ran, not that the app agrees it ran, which
      is the one failure a fast arrival is uniquely able to hide.
    check: Does each assert() touch at least one value the subject reads?
    if_no: Widen it until it does. An invariant that checks a value no subsequent step consumes lets the fast path diverge from the ui path exactly where it matters.
    gate: Reject any assert() using .then + expect, a conditional, or a one-shot read — the invariant must retry or it becomes the suite's newest race.
    output: assert() per state, each naming the read surface it observes

  - id: edges
    action: write
    description: >
      Declare edges between states and classify each one: a fast() seam exists today, a fast() seam
      is buildable against the backend, or the edge is irreducible — no ui() implementation is
      possible because no sequence of clicks produces the state ("an account with three years of
      billing history"). Every edge needs at least one of ui() or fast(); the graph refuses one
      with neither.
    output: edge() declarations plus the three-way classification per edge

  - id: irreducible-report
    action: analyze
    description: >
      Collect the irreducible edges into an explicit report. Full mode cannot walk them, and a run
      that silently skips a hop it cannot walk is not a full run — the runtime logs them, and the
      graph review must acknowledge them so nobody reads "full" as "everything was exercised".
    output: Irreducible-edge list with the reason each cannot be walked

  - id: subjects
    action: analyze
    description: >
      Decide per spec whether it needs an explicit .subject(from, to). The common case does not:
      the itinerary reaches the state and the spec body performs the subject, so the whole
      itinerary is prologue. An explicit subject is needed only when the thing under test is
      itself a graph edge — a spec about the payment hop, reached through a graph that also
      contains that hop.
    check: Would omitting .subject() let the itinerary fast-forward the behavior this spec exists to test?
    if_no: Leave it off. An unnecessary .subject() pins a route that would otherwise stay free to change.
    output: Per-spec subject decision, with the interval where one is needed

  - id: migration-order
    action: write
    description: >
      Order the migration by prologue length: the spec paying the most for the deepest prefix goes
      first, because it is the one whose green run proves the graph works. Convert one spec, run it
      three times consecutively in both fast and full mode, and only then convert the rest.
    check: 3/3 green in both modes on the pilot spec?
    if_no: The graph is wrong, not the spec. A fast-mode-only failure means an assert() is not observing what the ui path produces; a full-mode-only failure means a ui() edge was never really exercised before.
    output: Ordered migration plan plus pilot-spec evidence

  - id: record
    action: write
    description: >
      Record the graph and the per-run saving in ../../assets/ui/ui-test-tracker.md, and emit the
      graph document from ../../assets/ui/itinerary-graph-template.md.
    output: Graph document and updated tracker
```

### Output Template

```markdown
# Itinerary Graph — {suite}

**Specs modelled:** {n} · **Shared prologue:** {states} ({measured cost} per spec)
**Seam:** {seed/create endpoint} — {gated how} · **Default mode:** fast

## States

| State | Entry route | Arrival invariant asserts | Read surface |
|---|---|---|---|
| {state} | {route or —} | {what it checks} | {data-cy-value / aliased response} |

## Edges

| Edge | From → To | ui() | fast() | Irreducible |
|---|---|---|---|---|
| {edge} | {from} → {to} | yes | yes | no |

## Irreducible Edges

| Edge | Why no ui() exists | Consequence |
|---|---|---|
| {edge} | {state unreachable by clicking} | full mode reports it and runs fast |

## Subjects

| Spec | Explicit .subject() | Why |
|---|---|---|
| {spec} | {none — body performs subject \| from..to} | {reason} |

## Estimated Saving

| | Per spec | Suite ({n} specs) |
|---|---|---|
| Before | {t} | {t} |
| After (fast) | {t} | {t} |
| Saving | {t} | {t} per run |

## Migration Order

1. {spec} — {prologue length} — pilot, {3/3 fast, 3/3 full}
2. {spec} — {prologue length}
```

---

## UI Flake Triage

There is no separate UI flake workflow. Run **workflow 6, `triage-flaky-test`**, in
[../agent-playbook.claude-code.md](../agent-playbook.claude-code.md) — its evidence, reproduce,
root-cause, structural-fix, and proof-by-revert protocol applies unchanged — and substitute the UI
classification below for its generic taxonomy at the `classify` step.

| Class | Signature | Structural fix |
|---|---|---|
| **Race** | Fails on slow CI, passes locally; the failure point wanders between runs | Register interception before the action; gate entry on the hydration signal; assert through retrying queries, never through a one-shot read |
| **Stale session** | The first authenticated call returns 401; fails only partway through a run | Add or repair the session validate callback; for `storageState`, add the explicit validation the API does not provide |
| **Seed leak** | Fails only after certain other specs; unexpected entities present | Namespaced, seed-owned reset that runs before the test; remove dependence on teardown hooks |
| **Regression** | Reproduces deterministically once the seed and order are replayed | It is a bug. File it. The test did its job — do not patch the test |

Three UI-specific reproduction and diagnosis steps the general workflow does not carry:

| Step | Why it is UI-specific |
|---|---|
| **Widen the race window before concluding "unreproducible"** | Run headless rather than interactive, throttle CPU, and run against a production-mode build. Server-rendered apps hydrate faster on a warm dev server than on CI, which is exactly why the flake is CI-only |
| **Check the hydration or client-connect signal exists at all** | If the app never exposes "the client has taken over", every entry into the flow is a race with no observable to wait on. The fix is an app change, not a spec change — see network-and-antiflake.md |
| **Capture the accessibility tree on desktop failures** | There is no DOM snapshot to read. A tree dump at the moment of failure distinguishes absent from renamed from present-but-not-hittable, which a screenshot cannot |

Fix in the layer that owns the cause: a selector race is a command fix, a navigation or ordering
race is a step fix, and a data race is a seam fix. A fix applied in the spec is almost always in the
wrong layer, and will reappear in the next spec that uses the same step.

> For the classification detail and worked hydration race, see [network-and-antiflake.md](network-and-antiflake.md).
> For the general reproduce-and-prove protocol, see [../flaky-tests-and-determinism.md](../flaky-tests-and-determinism.md).

---

## Quick Reference: Which Workflow When

| Situation | Workflow | Duration |
|-----------|----------|----------|
| No UI test setup, or one worth discarding | bootstrap-test-architecture | 1-2 hours |
| Specs need text or CSS selectors to find anything | audit-identifier-coverage | 30-60 min per group |
| A journey needs regression coverage | author-flow-spec | 1-2 hours per flow |
| Several specs re-walk the same multi-hop setup before reaching what they test | model-itinerary-graph | 2-3 hours per suite |
| A UI spec fails intermittently | `triage-flaky-test` in [../agent-playbook.claude-code.md](../agent-playbook.claude-code.md), with the UI classification above | 30-120 min |
| An existing rough suite needs sequencing onto this architecture | Follow [migration-guide.md](migration-guide.md), then bootstrap the missing stages | Weeks, staged |
| Deciding what the UI suite should contain at all | `design-test-strategy` in [../agent-playbook.claude-code.md](../agent-playbook.claude-code.md) | 60-120 min |

## Integration Points

| File | How This Agent Uses It |
|------|----------------------|
| [index.md](index.md) | Runner selection, the three-layer rule, and the journey budget that gates workflow 3 |
| [selector-schema.md](selector-schema.md) | The compliance rules workflow 2 audits against |
| [command-layer.md](command-layer.md) | Query-vs-action discipline in the bootstrap command layer |
| [step-libraries.md](step-libraries.md) | Step and region shape in workflow 3 |
| [fixture-seams.md](fixture-seams.md) | Seam design in bootstrap; seeded preconditions in workflows 2 and 3; the hard prerequisite gating every `fast()` edge in workflow 4 |
| [itinerary-layer.md](itinerary-layer.md) | The state/edge model, the mode lattice, and the subject floor workflow 4 declares against |
| [bdd-cucumber-layer.md](bdd-cucumber-layer.md) | The Gherkin overlay — declarative vs imperative Given, edge tags — when the suite reads its itineraries from `.feature` files |
| [jump-to-sut.md](jump-to-sut.md) | Session helper, validation, deep-link entry, OAuth stance |
| [network-and-antiflake.md](network-and-antiflake.md) | Interception ordering, hydration signal, flake classification |
| [desktop-app-ui-testing.md](desktop-app-ui-testing.md) | Identifier conventions, adapter design, and failure artifacts for the native lane |
| [visual-regression-testing.md](visual-regression-testing.md) | Terminal-state checkpoint decisions in workflow 3 |
| [agentic-exploration.md](agentic-exploration.md) | Trace format consumed by workflow 3; guardrails for workflow 2 |
| [migration-guide.md](migration-guide.md) | Stage sequencing and CI tiering |
| [worked-example-storefront-suite.md](worked-example-storefront-suite.md) | The reference implementation every workflow output should resemble |
| [../agent-playbook.claude-code.md](../agent-playbook.claude-code.md) | Strategy, authoring, rehabilitation, and flake-triage workflows this file defers to |
| [../../assets/ui/ui-test-tracker.md](../../assets/ui/ui-test-tracker.md) | Where every workflow's state is recorded |
| [../../assets/ui/agent-audit-prompts.md](../../assets/ui/agent-audit-prompts.md) | Prompt templates for workflow 2 |
| [../../assets/ui/cypress-commands-starter.md](../../assets/ui/cypress-commands-starter.md), [../../assets/ui/cy-attrs-util.md](../../assets/ui/cy-attrs-util.md), [../../assets/ui/eslint-selector-rules.md](../../assets/ui/eslint-selector-rules.md) | Bootstrap starter artifacts |
| [../../assets/ui/itinerary-runtime/](../../assets/ui/itinerary-runtime/) | The runtime workflow 4's declarations compile against — graph, planner, executor, Cucumber overlay |
| [../../assets/ui/itinerary-graph-template.md](../../assets/ui/itinerary-graph-template.md) | The graph document workflow 4 emits |
| [../../assets/ui/cypress-cucumber-starter.md](../../assets/ui/cypress-cucumber-starter.md) | Preprocessor config and step-definition wiring when workflow 4's graph is driven from `.feature` files |

---
*Version: 0.1.0*
