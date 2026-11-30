# UX And Usability Testing

This file covers evaluating whether real people can operate the software under test — study
design, sample sizing, task writing, metrics (SUS/SEQ), session moderation, findings analysis,
and the automatable slice of accessibility testing. Read it when designing a usability study,
scoring one, or deciding which a11y checks belong in the automated suite versus a manual pass.
It does not cover UX/UI design or remediation, and it does not cover deep WCAG conformance work.

> For UX/UI design, design systems, and remediation, see **user-experience-engineer**.
> For deep WCAG 2.2 conformance and remediation, see **web-accessibility**.

The software under test may be a web app, a macOS app, a Windows app, or a Linux app. Study
design, metrics, and analysis are platform-agnostic; only the assistive-tech tooling and HIG
checklists below are platform-specific.

## What Usability Testing Is Not

- **Not a survey.** Asking "would you use this?" measures stated preference, which correlates
  poorly with actual behavior. Usability testing observes task *performance*.
- **Not a focus group.** Group discussion produces consensus opinions and anchors on the loudest
  participant. Usability sessions run one participant at a time.
- **Not asking users what they want.** Users are unreliable narrators of their own behavior
  (self-report bias) and are not designers — "I'd want a button here" is a symptom report, not a
  fix. The task is to observe where they fail and why, not to crowdsource the redesign.
- **Not a demo.** If the moderator is explaining the product, it is not a usability session.

The one sentence that separates the two: a survey tells you what people *say*; a usability test
tells you what people *do*. Treat verbal justification captured during think-aloud as a clue to
investigate, not as the finding itself.

## Study Types

| Type | What it answers | Cost | Sample size | When to use |
|------|-----------------|------|--------------|-------------|
| **Moderated, in-person** | Deep "why" behind failures; richest qualitative signal | High (facilitator + room/travel) | 5 per segment | Early-stage flows, high-stakes redesigns, when you need to probe live |
| **Moderated, remote** | Same as in-person, lower cost, wider recruiting pool | Medium | 5 per segment | Default choice for most moderated studies |
| **Unmoderated, task-recorded** | Task success/time at scale, no moderator bias | Low per participant, tooling cost | 8-15 per segment (noisier signal, no live probing) | Validating a fix, comparing two flows, tight timelines |
| **Guerrilla** | Fast directional read, cheap sanity check | Very low | 5-8, opportunistic (coffee shop, hallway, conference) | Early concept validation, no budget/time for recruiting |
| **Diary study** | Behavior and friction *over time*, outside a lab session | High (duration, analysis) | 8-12, over 1-4 weeks | Habitual or infrequent-use flows a single session can't surface |
| **A/B test** | Which variant performs better on a defined metric, at production scale | Low per-user, needs traffic | Statistical (power calc, not "5 users") | High-traffic flows where you can measure the real behavioral outcome, not a proxy |

A/B tests answer a different question than the other five: they measure outcome at scale, not
*why* a design fails. Use qualitative methods to find and diagnose problems, A/B to confirm a fix
moves the metric in production.

## Sample Sizing, Honestly

The commonly cited claim — **"5 users find 85% of usability problems"** — comes from Nielsen and
Landauer's 1993 model, itself built on Virzi's earlier binomial-detection work. The model:

```
problems_found(n) = 1 - (1 - p)^n
```

where `p` is the average single-user probability of hitting any given problem, typically
estimated around 0.31 in their pooled studies. At `p ≈ 0.31`, `n = 5` gives ≈ 85%.

**What the model actually assumes — and where it breaks:**

- **One `p` for the whole population.** Real problem-detection probability varies by problem
  (some are near-universal at `p ≈ 0.9`, others are edge-case-triggered at `p ≈ 0.05`) and by
  user. Averaging into one `p` overstates coverage of the *rare but severe* problems — exactly
  the ones most worth catching before they ship.
- **Homogeneous users.** The model assumes participants are draws from one population. A product
  used by first-time buyers, power users, and admins is three populations with three `p` curves.
  Five users drawn from a mixed pool underrepresents each segment.
- **Independent problems.** In practice, one confusing screen can mask a second problem behind
  it (the user never reaches the second screen), which the simple binomial model doesn't capture.
- It says nothing about *severity* — 85% of problems found says nothing about whether the 15%
  missed includes the one that blocks checkout for a fifth of users.

**Practical guidance:**

- **5 participants per distinct user segment**, not 5 total. Three segments (new user, returning
  user, admin) means three rounds of 5, not one round of 5 split across them.
- **Run multiple small rounds, iterate the design between them**, rather than one large study.
  Nielsen's own recommendation: spend the budget for 15 users as three rounds of 5 with design
  fixes between rounds — you catch more real problems because round 2 tests a design informed by
  round 1's findings, and round-1 fixes don't get re-broken by an issue round 1 never surfaced.
- For **rare-but-severe** risks (irreversible actions, data loss, security-adjacent flows),
  don't rely on 5-user coverage math at all — target those flows with a dedicated task and
  heuristic/expert review in addition to observed sessions.
- Unmoderated and diary studies need larger `n` (8-15+) because there is no moderator to recover
  a participant who misunderstands a task, adding noise that a moderated session would catch and
  correct live.

## Writing Tasks

A task scenario must let a participant discover the interface's own vocabulary rather than being
handed it.

**Rules:**

1. **Never use the UI's own label in the task wording.** If the button says "Export to CSV," the
   task says "Get this data into a spreadsheet you can send a colleague" — not "Export the data."
   Using the UI's label turns the task into a scavenger hunt for that exact string instead of a
   test of whether the label is findable and comprehensible.
2. **Give realistic context, not a command.** "You just moved and need to update your shipping
   address before your next order ships" beats "Change your address."
3. **Define success before the session**, in terms an observer can score without asking the
   participant. "Success = the new address appears on the order confirmation screen," not
   "user says they're done."
4. One task, one primary goal. Compound tasks ("update your address and also cancel the
   subscription") conflate two success signals into one observation.

```
BAD:  "Click the 'Bulk Export' button and export your report as a CSV."
GOOD: "Your manager asked for last month's sales numbers in a format Excel can open.
       Get her that file."
       Success: a .csv (or Excel-openable) file containing last month's sales data
       has been produced, regardless of the path taken.
```

## Metrics

| Metric | Definition | Notes |
|--------|-----------|-------|
| **Task success rate (binary)** | Completed / attempted, per defined success criterion | Score against the *pre-defined* criterion, not "did they seem satisfied" |
| **Task success rate (partial)** | Weighted credit for reaching intermediate milestones | Use when a task has meaningful sub-goals; report alongside, never instead of, binary |
| **Time on task** | Wall-clock from task start to success/abandon | Report median, not mean — a few very long outliers skew the mean badly |
| **Error rate** | Count of wrong turns (wrong click, wrong page, undo needed) per task | Distinguish *recovered* errors (found the way back) from *fatal* ones |
| **Assists required** | Moderator interventions needed to keep the session moving | Each assist should ideally end the "unmoderated success" claim for that task |
| **SUS (System Usability Scale)** | 10-item Likert (1-5) questionnaire, administered *after* the session | See scoring below |
| **SEQ (Single Ease Question)** | One 7-point item ("How difficult or easy was this task?") after *each task* | Cheap per-task signal; complements SUS's whole-product view |
| **NPS (Net Promoter Score)** | "How likely to recommend" 0-10 | **Not a usability metric.** Measures loyalty/advocacy sentiment, confounded by brand, price, and marketing. Do not substitute it for task-level measures. |

### Administering and Scoring SUS

Ten alternating positive/negative statements, 1 (strongly disagree) to 5 (strongly agree),
administered immediately after the session (not days later — recency matters).

```
1. I think that I would like to use this system frequently.
2. I found the system unnecessarily complex.
3. I thought the system was easy to use.
4. I think that I would need the support of a technical person to use this system.
5. I found the various functions in this system were well integrated.
6. I thought there was too much inconsistency in this system.
7. I would imagine that most people would learn to use this system very quickly.
8. I found the system very cumbersome to use.
9. I felt very confident using the system.
10. I needed to learn a lot of things before I could get going with this system.
```

Scoring:
- Odd items (positive): `score = response - 1`
- Even items (negative): `score = 5 - response`
- Sum the ten adjusted scores (range 0-40), multiply by 2.5 → total 0-100.

**A SUS score of 68 is the historical average across hundreds of studies (Sauro's dataset) — it
is not a passing threshold and not a percentage.** SUS is a *comparative*, not absolute,
instrument: use it to compare this product's score against its own prior rounds, or against a
competitor tested with the same instrument. A score of 72 is "above average," not "72% usable."
Small samples (n<12) produce wide confidence intervals on SUS — don't treat a single round's
score as precise.

## Running the Session

**Think-aloud protocol:**
- **Concurrent think-aloud** — participant narrates while performing the task. Cheap, immediate,
  but can alter task performance (verbalizing changes cognitive load) and doesn't work well for
  tasks under time pressure.
- **Retrospective think-aloud** — participant reviews a session recording afterward and narrates
  what they were thinking. Doesn't distort the task itself, but relies on memory and tends to
  rationalize decisions after the fact.
- Default to concurrent for most studies; use retrospective when task timing itself is the thing
  being measured.

**Moderator discipline:**
- **Tolerate silence.** The instinct to fill a quiet moment with a hint is the single most common
  way to contaminate a session. Give at least 10-15 seconds before intervening.
- **Ask what they're doing/expecting, never what to do next.** "What are you expecting to happen
  when you click that?" is a valid probe. "Try clicking the menu" is an intervention that erases
  the finding.
- **Non-leading probes only.** "What do you make of that?" not "Was that confusing?" — the latter
  supplies the answer.
- **Don't explain, don't defend the design, don't correct a wrong mental model mid-task.** If a
  participant misunderstands a label, let them act on the misunderstanding — that misunderstanding
  is the finding.
- **Log assists.** Every time you break protocol and help, note it — it caps that task's score at
  "assisted," not "unmoderated success."

## Analysis

1. **Affinity-map raw observations into findings.** Each observation is a single sticky-note-
   sized fact ("P3 clicked 'Account' looking for billing history, twice, before finding
   'Billing'"). Group observations across participants into a *finding* only when the pattern
   repeats — a single participant's confusion is a data point, not yet a finding.
2. **Rate severity** as roughly `frequency x impact x persistence`:
   - **Frequency** — how many participants hit it.
   - **Impact** — task-blocking > significant delay/workaround > cosmetic/preference.
   - **Persistence** — did it recur across the session (a real mental-model mismatch) or was it a
     one-time slip immediately self-corrected?
   A low-frequency, high-impact finding (one participant, but it caused irreversible data loss)
   still outranks a high-frequency cosmetic one — don't let a naive frequency count bury it.
3. **Convert each finding into a ticket** with:
   - The task and success criterion that exposed it.
   - The observed behavior (what the participant did, in their words + what they actually clicked).
   - Session clip timestamp or unmoderated-recording link as evidence.
   - Severity rating and the segment(s) it was observed in.
   - **A usability finding without an observed session behind it is an opinion, not a finding.**
     If nobody watched it happen, it belongs in a heuristic-review backlog, labeled as such — not
     filed as a usability-test result.

## Accessibility Testing

Two halves. Automated testing catches a narrow, real slice of WCAG failures; the rest requires a
human and, for a full pass, assistive technology.

> For deep WCAG 2.2 success-criterion-by-criterion conformance work and remediation, see
> **web-accessibility**.

### Automated

- **Tools:** axe-core (and its wrappers — `@axe-core/playwright`, `cypress-axe`, `jest-axe`),
  Lighthouse's accessibility audit, Pa11y.
- **Honest coverage estimate: automated tooling catches roughly 30-40% of WCAG 2.2 issues.**
  It reliably catches missing alt text, missing form labels, insufficient color contrast on
  static content, missing landmark roles, and invalid ARIA attribute usage. It cannot catch
  whether a `alt` text is *accurate*, whether a focus order matches the visual flow's *logic*, or
  whether a screen-reader announcement is comprehensible.
- **Wire it in at flow-terminal states only** — after a page has fully rendered and settled
  (post-navigation, post-async-load, modal-open, form-submitted), not mid-transition. Running an
  axe scan against a loading skeleton produces false positives and trains the team to ignore the
  gate.

```javascript
// Cypress + cypress-axe, at a terminal state
cy.visit('/checkout');
cy.get('[data-cy=checkout-summary]').should('be.visible'); // wait for settle
cy.injectAxe();
cy.checkA11y('[data-cy=checkout-summary]', {
  rules: { 'color-contrast': { enabled: true } },
});
```

### Manual and Assistive-Tech

- **Keyboard-only traversal.** Unplug the mouse. Every interactive element must be reachable via
  Tab/Shift-Tab, every action triggerable via Enter/Space, no keyboard trap (focus that can enter
  a widget but never leave it).
- **Focus order and visible focus.** Tab order must match the visual/logical reading order, and
  the current focus target must have a visible indicator at all times — never `outline: none`
  without a replacement.
- **Screen reader passes** — **VoiceOver** (macOS/iOS), **NVDA** and **JAWS** (Windows), **Orca**
  (Linux). **Each behaves differently; testing one is not testing all.** JAWS and NVDA differ in
  how they announce live regions and form validation; VoiceOver's rotor navigation model has no
  direct Windows equivalent. A pass on NVDA alone is not an accessibility sign-off.
- **Zoom/reflow at 200-400%.** Content must reflow to a single column without horizontal
  scrolling or clipped/overlapping text (WCAG 1.4.10 Reflow).
- **Reduced motion.** Respect `prefers-reduced-motion` (web) or the platform's equivalent
  (Reduce Motion on macOS, Windows' "Show animations" setting); verify animations are suppressed
  or substantially reduced, not just shortened.
- **Color-contrast verification** beyond automated static checks — text over images/gradients,
  focus-indicator contrast, and non-text UI component contrast (WCAG 1.4.11), which most
  automated tools skip.

## Platform HIG Conformance Checks

Each platform has its own convention set; a usability pass should verify the app matches the
platform its users already know, not just that it "works."

| Platform | Guideline | Check list |
|----------|-----------|-------------|
| **macOS** | Apple Human Interface Guidelines | Standard menu bar (App/File/Edit/View/Window/Help), platform keyboard shortcuts (Cmd+W close, Cmd+Q quit, Cmd+, preferences), window behavior (zoom vs fullscreen, restore state), Full Keyboard Access mode works end to end |
| **Windows** | Fluent / Windows App Design guidelines | Full keyboard operability, correct behavior under Windows High Contrast themes, DPI scaling at 100/150/200% without clipped or blurry UI, standard Alt-key menu access where a menu bar exists |
| **Linux** | GNOME HIG / freedesktop.org conventions | Standard window controls and keybindings for the target desktop environment (GNOME/KDE), AT-SPI-exposed roles/names on custom widgets, respects the user's system theme (including high-contrast variants) |
| **Web** | Responsive design conventions | Breakpoints behave correctly at common viewport widths, touch targets meet the ~44x44px (iOS) / 48x48dp (Android/Material) minimum on touch viewports, pinch-zoom is not disabled |

> For platform-native UI automation mechanics behind these checks, see
> [ui/desktop-app-ui-testing.md](ui/desktop-app-ui-testing.md).
> For web UI test architecture generally, see [ui/index.md](ui/index.md).

## What Can Be Automated vs What Cannot

| Automatable | Not automatable |
|-------------|------------------|
| Contrast ratios against static text/background | Whether a label is *comprehensible* to a first-time user |
| Missing form labels / alt text / ARIA attributes | Whether the flow matches the user's mental model |
| Focus traps and keyboard reachability | Whether an error message is *actionable*, not just present |
| Reflow at defined breakpoints | Whether the visual hierarchy draws attention to the right element |
| Visual regression (pixel/DOM diff against a baseline) | Whether a *changed* visual is an improvement or a regression in comprehension |
| Screen-reader-announceable name/role/value presence | Whether the announced sequence tells a coherent story |

Automated checks tell you the interface is *technically* operable. Only observation tells you
whether it is *understandable*. Neither substitutes for the other — run both.

## Wiring It Into the Suite

- **A11y assertions at flow-terminal states** — as shown above, scanning only settled screens,
  not mid-transition states. Fail the build on new violations; track known ones as tracked debt,
  not suppressed silently.
- **Visual regression scoped to regions**, not full-page, to avoid noise from unrelated dynamic
  content. See [ui/visual-regression-testing.md](ui/visual-regression-testing.md) for baseline
  management and masking strategy.
- **Manual and assistive-tech passes run on a periodic cadence, not per-commit.** A full
  keyboard-and-screen-reader pass on every PR is not viable; run it per release candidate or on a
  fixed schedule (e.g., monthly) against the critical-path flows, and after any change that
  touches focus order, ARIA structure, or navigation.
- Track findings from both the automated gate and the periodic manual pass in the same ticket
  pipeline described above — a manual finding is not lesser evidence than an automated one, as
  long as it has an observed instance behind it.

## Moderator Script Skeleton

A compact outline; the full script with per-task probes and a scoring sheet lives in
[assets/usability-test-script.md](../assets/usability-test-script.md).

```
1. Welcome + consent (recording, think-aloud explanation, "there are no wrong answers,
   you are not being tested — the product is")
2. Warm-up / background questions (role, relevant prior experience — keep brief)
3. Per task, repeated:
   a. Read the task scenario aloud (never the UI's own labels)
   b. Silent observation; log timestamps of confusion, wrong turns, assists
   c. SEQ rating immediately after the task
   d. Brief non-leading probe on any observed friction
4. Post-session SUS questionnaire
5. Closing: any general feedback, thank participant, stop recording
```

> For the full command-layer and step-library patterns used to script *automated* flows,
> see [ui/command-layer.md](ui/command-layer.md) and [ui/step-libraries.md](ui/step-libraries.md).
> For test strategy and where usability work sits in the overall plan, see
> [test-strategy-and-architecture.md](test-strategy-and-architecture.md).
