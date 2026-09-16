# Visual Regression Testing

Screenshot diffing as an engineered part of the suite rather than a bolt-on that gets abandoned in a quarter. Read this before adding your first visual test, or when an existing visual suite has degraded into "approve all." The recurring thesis: visual testing fails on **environment variance and scope**, not on the diff algorithm, and both are fixable up front.

## What It Catches, and What It Costs

Assertion-based tests verify what you thought to assert. Visual tests verify everything you did not.

| Visual regression catches | Assertion tests do not, because |
|--------------------------|--------------------------------|
| A CSS change that collapses a layout on one breakpoint | No assertion describes "the sidebar is beside the content" |
| An overlapping element after a font-stack change | Text content is correct; only geometry broke |
| A z-index regression hiding a control behind an overlay | The element exists, has correct text, and is technically visible to the DOM |
| A design-token change rippling into an unintended component | Nobody asserts on hex values in twelve components |
| A dependency bump silently restyling a third-party widget | The widget is outside your assertions entirely |
| Dark-mode or RTL breakage | Rarely covered by explicit assertions |

| It costs | Magnitude |
|----------|-----------|
| Baseline storage and repo/LFS weight | Hundreds of PNGs per suite; real for monorepos |
| Review labor on every intentional design change | The dominant cost. A token change can touch every baseline |
| A controlled rendering environment | A container image you now maintain |
| False-failure triage | The cost that kills suites when unmanaged |

The failure signature of an unmanaged visual suite: diffs appear on unrelated PRs, reviewers cannot tell intentional from accidental, "approve all baselines" becomes the ritual, and the suite now detects nothing while still costing CI minutes. Every recommendation below exists to prevent that specific outcome.

## Baseline Management

A baseline is **source-controlled test data that encodes an approved design decision.** Treat it exactly like a golden/approval file: an update is a change to the specification, reviewed as such.

| Question | Answer |
|----------|--------|
| Where do baselines live? | In the repo, next to the spec, when count and size allow (hundreds of images, LFS beyond that). In the SaaS provider's store when you have bought the review workflow |
| Who approves an update? | A reviewer who can judge the design — the same bar as approving the code change that caused it |
| Are baselines per-branch? | Baselines belong to the branch; the *comparison target* is the merge base. A PR diffs against the base branch's baselines, not against whatever ran last |
| How are they updated? | A deliberate, single-purpose commit (`--update-snapshots` and equivalents), never mixed into a large feature diff |
| What about a new component? | Its first baseline is generated and reviewed as new content — a reviewer looks at the image, not just the filename |

**Review workflow that works:** the diff artifact must be rendered in the review surface — side-by-side baseline, actual, and diff overlay. If a reviewer has to download a zip from CI artifacts to see what changed, they will not, and approval becomes rubber-stamping. This is the single feature that SaaS providers actually sell.

**Baseline rot** is the slow decay where baselines encode bugs. It arrives three ways: approving a diff without looking; regenerating all baselines to clear a red build; and generating baselines on a developer machine whose rendering differs from CI. The controls:

- Never allow a bulk regenerate to land in the same PR as feature work.
- Generate baselines **only** in the pinned CI environment — a `make update-baselines` target that runs the same container CI does, not a local run.
- Audit periodically: pick five baselines at random per quarter and confirm they show correct UI.

> For the same discipline applied to non-image approval tests, see [../xunit-test-patterns.md](../xunit-test-patterns.md).

## The Flake Problem

This is why most visual suites are abandoned. Each source below produces sub-pixel-to-few-pixel differences that a naive diff reports as a failure.

| Source | Mechanism | Mitigation |
|--------|-----------|-----------|
| **Font rendering across OS** | macOS, Windows, and Linux use different rasterizers, hinting, and subpixel strategies. The *same* font renders differently on each | Generate and compare baselines in **one pinned container image**. Never mix local-macOS baselines with Linux CI |
| **Missing fonts** | The container lacks a webfont and falls back, shifting every text metric | Bake fonts into the image; assert `document.fonts.ready` before capture; self-host fonts rather than fetching from a CDN at test time |
| **Antialiasing** | Edge pixels differ between renders, especially on curves and text | Use a diff algorithm with antialiasing detection (pixelmatch has it); set a small per-pixel color threshold — not a large pixel-count budget |
| **GPU vs software rendering** | Hardware compositing, filters, shadows, and transforms rasterize differently | Force consistent rendering in the image (software rendering or a fixed GPU stack) and pin it. Choose one and never mix |
| **Scrollbar width** | Overlay scrollbars vs classic scrollbars change layout width | Pin OS/browser scrollbar behavior in the image; hide scrollbars via injected CSS at capture time |
| **Animation and transition timing** | The capture lands mid-transition | Disable animations globally at capture: `animations: 'disabled'` where the runner supports it, plus injected `*{animation:none!important;transition:none!important}` |
| **Caret blink** | The text cursor is present in one capture, absent in the next | Hide the caret at capture (`caret: 'hide'`) or blur the focused element first |
| **Dynamic content** | Dates, relative times, UUIDs, order numbers, avatars, randomized ads/recommendations | Freeze time and seed randomness; stub the network for these regions; mask what genuinely cannot be made deterministic |
| **Lazy-loaded images** | Capture races the image decode | Await network idle for the region, or `img.decode()`; stub images to a fixed local asset |
| **Viewport and DPR** | Different device pixel ratios produce different-sized images | Pin viewport and `deviceScaleFactor` explicitly in config |

The determinism levers are the same five as everywhere else in the suite — time, randomness, concurrency, ordering, external I/O — with rendering environment added as a sixth that is unique to visual testing.

> For the general determinism toolkit, see [../flaky-tests-and-determinism.md](../flaky-tests-and-determinism.md).

**The masking tradeoff.** Masking paints a solid rectangle over a region before diffing. It is the right tool for content that is genuinely nondeterministic and outside your control — a third-party ad slot, a live metric. It is the **wrong** tool for content you could have made deterministic, because a mask is permanent blindness: every future regression inside that rectangle goes undetected. Order of preference: make it deterministic (freeze the clock, seed the data, stub the endpoint) → stub the region with a fixture → mask. Reach for masking third, and record why in a comment next to it.

## Scoping: Region Screenshots, Not Full Pages

Full-page and viewport screenshots are the primary cause of baseline churn. Any change anywhere on the page invalidates the image, so a header tweak diffs every page baseline, and reviewers learn that diffs are noise.

Scope every capture to a **`data-cy` region** — the same semantic region concept the selector schema already gives you.

```ts
// Playwright: region-scoped, animations off, dynamic slot masked
await expect(page.locator('[data-cy="order-summary"]')).toHaveScreenshot('order-summary.png', {
  animations: 'disabled',
  caret: 'hide',
  mask: [page.locator('[data-cy="live-inventory-count"]')],
  maxDiffPixelRatio: 0.002,
});
```

```ts
// Cypress: same discipline, at a terminal state
cy.getByCy('order-confirmation').should('be.visible');
cy.getByCy('order-summary').screenshot('order-summary');   // region, not viewport
```

| Scope | Baselines invalidated by a header change | Use for |
|-------|------------------------------------------|---------|
| Full page | All | Almost never. Occasionally a single "whole page composition" smoke baseline per template |
| Viewport | Most | Rarely — it also bakes in scroll position |
| **Region (`data-cy`)** | Only the header's own baseline | The default |
| Component in isolation | Only that component's | The best case — see below |

Region names should match the semantic roles already in the markup, so the baseline filename tells a reviewer what they are looking at without opening it.

> For the region/role attribute contract, see [selector-schema.md](selector-schema.md).

## Diff Algorithms and Thresholds

| Approach | How it works | Strength | Weakness |
|----------|-------------|----------|----------|
| **Naive pixel diff** | Exact RGB equality per pixel | Trivial, fast | Unusable — fails on every antialiasing difference |
| **Perceptual pixel diff** (pixelmatch, ODiff) | Per-pixel color distance in a perceptual space (pixelmatch uses YIQ), with antialiasing detection | The practical default; fast, explainable, deterministic | Blind to whether a difference matters semantically; a 3px shift of a whole block reports as a large diff |
| **Structural similarity (SSIM)** | Compares local luminance/contrast/structure windows | Tolerates uniform rendering variance well | Harder to reason about a failure; thresholds are less intuitive |
| **Visual AI** (Applitools and similar) | Model-based judgment of whether a difference is human-noticeable | Dramatically fewer false positives; handles layout shift sensibly | Proprietary, priced per check, and non-deterministic in a way that makes a failure harder to argue with |

**Threshold parameters, and what each actually controls:**

| Parameter | Controls | Failure mode when misused |
|-----------|----------|--------------------------|
| Per-pixel color threshold (e.g. Playwright's `threshold`, default 0.2 in YIQ) | How different two pixels must be to count as differing | Too high: a real color-token change passes. Too low: antialiasing fails everything |
| `maxDiffPixels` | Absolute count of differing pixels tolerated | Scales wrongly across image sizes — 200px is nothing on a full page and everything on a badge |
| `maxDiffPixelRatio` | Proportion of the image tolerated | The better global default, but still wrong per-image (a sparse component vs a dense table) |

**Why a single global tolerance is always wrong.** A tolerance loose enough to absorb antialiasing on a dense text-heavy table is loose enough to hide a missing icon in a sparse toolbar. Set a conservative global default, then override per image where you have a specific justification, and write the justification down:

```ts
// dense data grid: text antialiasing dominates, so allow a wider ratio
await expect(grid).toHaveScreenshot('orders-grid.png', { maxDiffPixelRatio: 0.004 });

// sparse status badge: any pixel change is meaningful
await expect(badge).toHaveScreenshot('status-badge.png', { maxDiffPixelRatio: 0 });
```

If you find yourself raising a threshold to make a test pass, the correct move is almost always to fix the environment variance instead. Raising the threshold trades a false positive today for a false negative forever.

## When Visual Testing Earns Its Keep

| High value | Why |
|-----------|-----|
| **Design systems and component libraries** | Components render in isolation with fixed props — deterministic by construction. One token change should diff exactly the components it affects, and that is the signal you want |
| **Marketing and landing pages** | Layout *is* the product; content is static; breakage is directly commercial |
| **Charting and data visualization** | Output is inherently visual and nearly impossible to assert on field-by-field |
| **Print/PDF and email template rendering** | No practical DOM to assert against |
| **Theme, dark mode, and RTL variants** | The combinatorial surface no one writes assertions for |

| Low value | Why |
|----------|-----|
| **Data-heavy application screens** | Content varies per environment and per run; baselines churn constantly |
| **Anything with live third-party embeds** | Ads, maps, social widgets — you are diffing someone else's release cadence |
| **Flows rather than states** | A screenshot captures a state; a flow needs assertions |
| **As a substitute for missing assertions** | A visual diff tells you *something* changed, never *what is wrong*. It is a detector, not a diagnosis |

The rule: visual testing is a **safety net under deterministic rendering**, not a coverage strategy. Where you cannot make rendering deterministic, do not add a visual test — add the assertion you were avoiding.

## Component-Level Visual Testing: The Sweet Spot

Component-level visual testing solves the flake problem structurally rather than by tolerance tuning. A component rendered in isolation with fixed props has no network, no clock, no route, and no shared state. That is the whole determinism problem removed at the source.

The pattern:

```tsx
// Button.stories.tsx — one story per meaningful variant; the story IS the test case
export const Primary   = { args: { variant: 'primary', children: 'Place order' } };
export const Disabled  = { args: { variant: 'primary', disabled: true, children: 'Place order' } };
export const Loading   = { args: { variant: 'primary', loading: true, children: 'Place order' } };
export const LongLabel = { args: { variant: 'primary', children: 'Place order and continue shopping' } };
```

One baseline per variant, per theme, per breakpoint you actually support. This is the only place where a large baseline count is healthy, because each image is small, isolated, and maps to exactly one design decision.

| Practice | Reason |
|----------|--------|
| One story per **meaningful** variant, not per prop combination | Prop-combination explosion is a combinatorial problem — reduce it with pairwise, not with more baselines |
| Freeze anything time- or random-derived in story args | Restores determinism at the cheapest possible layer |
| Capture themes and RTL as separate baselines of the same story | These are the variants regressions actually hide in |
| Keep interaction states (hover, focus, error) as their own stories | Capturing them by driving the component reintroduces timing |

Use the input-reduction techniques for variant selection rather than enumerating: seven boolean props is 128 stories, and pairwise gets the interaction coverage in a fraction of that.

> For reducing the variant matrix, see [../combinatorial-testing-oats.md](../combinatorial-testing-oats.md).

## Cross-Platform and Desktop

Desktop application screenshots carry every web variance source plus several more: window chrome drawn by the OS, the active system theme and accent color, title-bar height and style, DPI scaling, and platform-native control rendering.

| Rule | Rationale |
|------|-----------|
| **Per-platform baselines, never one shared baseline** | macOS and Windows render the same app differently by design. A shared baseline forces a tolerance so loose it detects nothing |
| Capture the **window content region**, excluding OS chrome, where the API allows | Removes title-bar and border variance you do not own |
| Pin theme, accent color, DPI scale, and resolution in the runner image | Same reason as the browser container |
| Prefer capturing an in-app region over the whole window | Same scoping argument as region-over-full-page on the web |
| Budget far fewer desktop visual baselines than web ones | Higher variance and higher CI cost per capture |

Browser-based cross-browser visual testing has the same rule: separate baselines per browser engine. Chromium, Firefox, and WebKit rasterize text differently; one shared baseline across engines cannot be made to work.

> For the desktop capture and environment-pinning mechanics, see [desktop-app-ui-testing.md](desktop-app-ui-testing.md).

## Tooling Landscape

| Tool | Model | Notes |
|------|-------|-------|
| **Playwright `toHaveScreenshot`** | Built in, self-hosted | Best out-of-box story: per-image thresholds, `mask`, `animations: 'disabled'`, `caret: 'hide'`, `stylePath` for injected CSS, and an official container image that makes pinning trivial. Start here if you are on Playwright |
| **Cypress image-diff plugins** (e.g. `cypress-image-diff-js`, `jest-image-snapshot`-style setups) | Community plugins, self-hosted | Cypress has no first-party visual API; capability and maintenance vary by plugin. Evaluate the specific plugin's activity before adopting |
| **BackstopJS** | Self-hosted, config-driven | Standalone scenario runner with a good HTML report; independent of your test runner. Good for marketing-page suites |
| **reg-suit** | Self-hosted, storage-backed | Publishes reports and baselines to your own S3-compatible storage; bring-your-own capture step |
| **Percy** (BrowserStack) | SaaS | Uploads DOM snapshots and re-renders server-side across widths/browsers — this sidesteps local rendering variance entirely, which is its real value. Priced per snapshot |
| **Chromatic** | SaaS, Storybook-native | Purpose-built for the component-library case; strong review UI and per-story baseline history. The natural pairing with the Storybook pattern above |
| **Applitools** | SaaS, visual-AI diffing | The lowest false-positive rate; the tradeoff is proprietary, non-deterministic judgment and per-check pricing |

**Self-hosted vs SaaS.** The capture and the diff are commodity — pixelmatch is open source and Playwright ships a competent pipeline. What SaaS actually sells is (a) the **review workflow**: rendered diffs in the PR, approve/reject with history, and per-branch baseline management, and (b) for the DOM-snapshot providers, **rendering-environment neutrality**, because they render on their infrastructure instead of yours.

Decide on that basis. If your team will build a review UI and maintain a pinned container, self-host. If baseline review would otherwise happen through downloaded CI artifacts — which means it would not happen — buy it, because an unreviewed baseline is worse than no baseline.

## Integration With A11y Checkpointing

Visual and accessibility checks are both **whole-region, expensive, terminal-state** checks. They share the same trigger, the same scoping rule, and the same cost argument, so run them together at flow-terminal states:

```ts
payWithSavedCard();
cy.getByCy('order-confirmation').should('be.visible');   // terminal state reached

cy.injectAxe();
cy.checkA11y('[data-cy="order-confirmation"]');           // semantic correctness
cy.getByCy('order-confirmation').screenshot('checkout-confirmation');  // visual correctness
```

They are complementary rather than redundant: axe catches problems that are invisible (missing labels, insufficient contrast ratios computed from styles, invalid ARIA); visual diffing catches problems that are only visible (overlap, clipping, layout collapse). Neither substitutes for the other, and running both at every step instead of at terminal states multiplies runtime while diffing transient, half-rendered states.

> For terminal-state checkpointing and where it sits in a spec, see [network-and-antiflake.md](network-and-antiflake.md).
> For the a11y evaluation side, see [../ux-and-usability-testing.md](../ux-and-usability-testing.md) and **web-accessibility**.
> For tiering visual runs into PR versus nightly gates, see [../ci-test-orchestration.md](../ci-test-orchestration.md).

## Adoption Sequence

Do not switch the whole suite on at once — a hundred simultaneous unreviewed baselines is baseline rot on day one.

1. **Pin the environment first.** A container image with fonts, locale, timezone, viewport, DPR, and rendering mode fixed. Prove it by running the same capture ten times and getting a zero-pixel diff. Do not proceed until that passes.
2. **Start with the design system.** Component-level, isolated, deterministic — the highest signal-to-noise, and it validates the whole pipeline cheaply.
3. **Add terminal-state region captures** to the existing critical journeys — one region per journey, alongside the a11y checkpoint already there.
4. **Set thresholds conservatively**, then loosen per image only with a written justification.
5. **Wire the review surface** before opening it to the team. If reviewers cannot see the diff in the PR, stop and fix that first.
6. **Track the false-positive rate** as a suite health metric. Above roughly one in twenty visual failures being environmental, the pipeline is broken — fix the environment, not the thresholds.
