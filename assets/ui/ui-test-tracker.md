# UI Test Tracker

Track a UI-automation engagement from starting state through a steady-state suite. One tracker per
app or per platform lane. The migration-stage and coverage tables exist so that "we improved the
suite" is a claim with evidence behind it; the journey budget exists so the E2E tier stops growing
silently.

> For the stage sequencing this tracker mirrors, see [../../references/ui/migration-guide.md](../../references/ui/migration-guide.md).
> For the workflows that populate it, see [../../references/ui/agent-playbook-ui.claude-code.md](../../references/ui/agent-playbook-ui.claude-code.md).

**How to use this:** fill Engagement Metadata and the migration stages before touching code — the
starting state is the only baseline you get. Update the coverage and flow tables after each audit
or authored flow. Every flake gets a log row even when the fix is trivial, because the value of the
log is the class distribution, not the individual entries.

## Engagement Metadata

- **App / repo**: ___
- **Runner**: ___ *(Cypress / Playwright / XCUITest / FlaUI / Appium / dogtail)*
- **Platforms in scope**: ___ *(web / macOS / Windows / Linux / Electron / Tauri)*
- **Starting state**: ___ *(e.g. component-only Cypress, identifiers present, no seams)*
- **Owner**: ___
- **Started**: ___
- **Current phase**: Survey / Command layer / Sessions / Seams / Flows / Steady state

## Migration Stages

| # | Stage | Status | Completed | Notes |
|---|-------|--------|-----------|-------|
| *0* | *Runner chosen against constraints, not taste* | *☑ Done* | *2026-01-14* | *Playwright — multi-origin auth* |
| 1 | Command / locator layer implemented | ☐ Not started | | |
| 2 | E2E configuration alongside component | ☐ Not started | | |
| 3 | Programmatic session + validate callback | ☐ Not started | | |
| 4 | Fixture seams — gated, idempotent, run-scoped | ☐ Not started | | |
| 5 | Step libraries for budgeted journeys | ☐ Not started | | |
| 6 | Identifier audit + gap PRs | ☐ Not started | | |
| 7 | Selector-ban lint at error level | ☐ Not started | | |

## Identifier Coverage

Web surfaces audit `data-cy*`; desktop surfaces audit accessibility identifiers. Score is
interactive-elements-identified, not element count.

| Route / screen | Contract | Last audit | Score | Top gap | Blocks journey | Gap PR |
|----------------|----------|-----------|-------|---------|----------------|--------|
| */checkout* | *data-cy* | *2026-01-20* | *41%* | *5 unannotated shipping inputs* | *checkout-saved-card* | *#412* |
| | | | | | | |
| | | | | | | |

### Present but Unstable

Identifiers that pass a presence check and still break. Track separately — they are worse than
absent ones, because an audit score hides them.

| Identifier | Surface | Why unstable | Fixed |
|------------|---------|--------------|-------|
| *data-cy-id="0"* | *SearchResults* | *array index — breaks on reorder* | *☐* |
| | | | ☐ |

## Journey Budget

The E2E tier's size is a decision, not an outcome. Adding a journey means removing one or raising
the budget here explicitly.

- **Budget**: ___ journeys · **Implemented**: ___ · **Last raised**: ___ *(why: ___)*

| Journey | Consequence of silent breakage | In budget | Implemented |
|---------|-------------------------------|-----------|-------------|
| *checkout-saved-card* | *revenue — orders stop* | *☑* | *☑* |
| | | ☐ | ☐ |

## Flow Inventory

| Flow | Seed scenario | Steps file | Spec | Tier | 3x green | Error-path variant | Terminal checkpoint |
|------|--------------|-----------|------|------|----------|--------------------|---------------------|
| *checkout-saved-card* | *checkout-baseline* | *steps/checkout.ts* | *e2e/checkout.cy.ts* | *core* | *☑* | *☑ 500 on POST /orders* | *a11y + visual* |
| | | | | | ☐ | ☐ | |

## Desktop Harness Status

One row per platform lane. A lane is not "done" until it runs on CI in a real session, not just on
a developer machine.

| Platform | Harness | Identifier convention | Local green | CI green | Session/permission blockers |
|----------|---------|----------------------|-------------|----------|----------------------------|
| *macOS* | *XCUITest* | *accessibilityIdentifier* | *☑* | *☐* | *TCC grant not persisted on ephemeral runners* |
| macOS | | | ☐ | ☐ | |
| Windows | | | ☐ | ☐ | |
| Linux | | | ☐ | ☐ | |

**Environment pinning** *(each unpinned item is both flake and visual-diff churn)*:
resolution ☐ · DPI / scale factor ☐ · locale ☐ · timezone ☐ · theme ☐ · animations disabled ☐

**Failure artifacts captured**: screenshot ☐ · accessibility-tree dump ☐ · app log ☐ · video ☐

## Visual Baseline Health

Baseline health is measured by review behavior, not by test count. A rising unreviewed-approval
rate means the suite has stopped detecting anything.

| Metric | Value | Target | Note |
|--------|-------|--------|------|
| Baseline count | | | |
| Baselines scoped to a region (not full page) | | 100% | |
| Diffs on the last 20 PRs | | | |
| Of those, intentional | | | |
| "Approve all" events in the last month | | 0 | *the abandonment signal* |
| Baselines with no owning spec | | 0 | |
| Storage / LFS weight | | | |

| Date | Bulk baseline update | Cause | Reviewed by | Images |
|------|---------------------|-------|-------------|--------|
| *2026-02-03* | *token palette change* | *intentional* | *___* | *87* |
| | | | | |

## CI Budget

| Gate | Contents | Runtime | Budget | Within? |
|------|----------|---------|--------|---------|
| PR | component + smoke | | ≤ 10 min | ☐ |
| Merge | core journeys + error paths | | ≤ 20 min | ☐ |
| Nightly | full matrix + a11y + visual + 3x repeat on changed specs | | — | ☐ |

## Flake Log

> Full root-cause detail belongs in [../flake-triage-log.md](../flake-triage-log.md); this is the UI roll-up.

| Date | Spec / test | Class | Layer fixed in | Fix | Post-fix green runs |
|------|-------------|-------|----------------|-----|---------------------|
| *2026-01-22* | *checkout "pays with saved card"* | *race* | *step* | *interception moved above the click* | *5/5* |
| | | | | | |

**Class distribution** *(a concentration points at an architectural cause, not unlucky tests)*:
race ___ · stale session ___ · seed leak ___ · regression ___

## Retry Policy

Retries hide the flake rate that justifies fixing flakes. Record any that exist so they are visible.

| Where | Retries configured | Justification | Removal date |
|-------|-------------------|---------------|--------------|
| | | | |

## Decisions & Trade-offs

| Date | Decision | Rationale | Revisit when |
|------|----------|-----------|--------------|
| *2026-01-14* | *per-platform desktop suites, no shared adapter* | *only 2 shared flows* | *3rd platform or 5th shared flow* |
| | | | |
