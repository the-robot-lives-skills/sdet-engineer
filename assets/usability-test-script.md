# Usability Test Script

A moderator's fillable session script for a moderated usability test, platform-aware across
web, macOS, Windows, and Linux desktop. Covers logistics, the verbatim introduction, warm-up,
five task blocks, SEQ/SUS scoring, debrief, a findings roll-up, and an accessibility pass
appendix.

> For sample sizing, unmoderated protocols, and SUS interpretation depth, see [ux-and-usability-testing.md](../references/ux-and-usability-testing.md).

## How to use this

Read the Introduction Script verbatim — don't paraphrase; consistency across sessions is what
makes findings comparable. Fill one Task Block per task; five are provided, duplicate or trim
to fit the study.

## Session Logistics

| Field | Value |
|---|---|
| Participant ID | |
| Segment | |
| Date | |
| Platform / device | web / macOS / Windows / Linux — specify: |
| Build under test | |
| Moderator | |
| Notetaker | |
| Recording consent obtained? | [ ] yes  [ ] no |

## Pre-Session Checklist

- [ ] Environment reset (browser profile / VM snapshot / app state cleared)
- [ ] Test account in known starting state
- [ ] Recording setup tested (audio levels, screen capture, backup recorder)
- [ ] Backup plan ready if primary recording fails
- [ ] Task materials and consent form printed or on screen

## Introduction Script (read verbatim)

> "Thank you for joining today. We're going to ask you to try out a piece of software and
> complete a few tasks. I want to be clear up front: **we are testing the software, not you**
> — there are no wrong answers, and if something is confusing or doesn't work, that's exactly
> what we need to find out.
>
> As you work, please think out loud — tell us what you're looking at, what you expect to
> happen, and what you're trying to do. It'll feel unnatural at first, that's normal.
>
> I won't be able to help you or answer questions about how the software works during the
> tasks — if you get stuck, try to do what you'd normally do, and just narrate that.
>
> This session is being recorded [if applicable] for internal review only. Do you consent to
> being recorded? [wait for verbal yes/no, log it above]
>
> Any questions before we start?"

## Warm-Up Questions

| # | Question | Response |
|---|---|---|
| 1 | | |
| 2 | | |
| 3 | | |
| 4 | | |
| 5 | | |
| *1* | *How often do you use [category of tool] in your work?* | |

## Task Blocks

Template below, repeated five times. Task scenario wording must describe a goal, not the UI —
never name a button/menu/label the participant needs to find.

### Task Block 1

| Field | Value |
|---|---|
| Task scenario (read aloud, goal-oriented, no UI labels) | |
| Success criterion (defined before the session) | |
| Max time | |
| Observed path (notes) | |
| Success | [ ] full  [ ] partial  [ ] fail |
| Time on task | |
| Errors | |
| Assists given | |
| Verbatim quotes | |
| Moderator probes used | "What were you expecting?" / "What would you do next?" / "How did that compare to what you thought?" |

### Task Block 2

| Field | Value |
|---|---|
| Task scenario | |
| Success criterion | |
| Max time | |
| Observed path | |
| Success | [ ] full  [ ] partial  [ ] fail |
| Time on task | |
| Errors | |
| Assists given | |
| Verbatim quotes | |
| Moderator probes used | |

### Task Block 3

| Field | Value |
|---|---|
| Task scenario | |
| Success criterion | |
| Max time | |
| Observed path | |
| Success | [ ] full  [ ] partial  [ ] fail |
| Time on task | |
| Errors | |
| Assists given | |
| Verbatim quotes | |
| Moderator probes used | |

### Task Block 4

| Field | Value |
|---|---|
| Task scenario | |
| Success criterion | |
| Max time | |
| Observed path | |
| Success | [ ] full  [ ] partial  [ ] fail |
| Time on task | |
| Errors | |
| Assists given | |
| Verbatim quotes | |
| Moderator probes used | |

### Task Block 5

| Field | Value |
|---|---|
| Task scenario | |
| Success criterion | |
| Max time | |
| Observed path | |
| Success | [ ] full  [ ] partial  [ ] fail |
| Time on task | |
| Errors | |
| Assists given | |
| Verbatim quotes | |
| Moderator probes used | |

## Post-Task SEQ (Single Ease Question)

Ask after each task: "Overall, how difficult or easy was this task?"

| Task # | SEQ Rating (1 = very difficult, 7 = very easy) |
|---|---|
| 1 | |
| 2 | |
| 3 | |
| 4 | |
| 5 | |

## Post-Session: SUS (System Usability Scale)

Read each item exactly as written. Participant rates 1 (strongly disagree) to 5 (strongly
agree).

| # | Item (exact standard wording) | Rating (1-5) |
|---|---|---|
| 1 | I think that I would like to use this system frequently. | |
| 2 | I found the system unnecessarily complex. | |
| 3 | I thought the system was easy to use. | |
| 4 | I think that I would need the support of a technical person to be able to use this system. | |
| 5 | I found the various functions in this system were well integrated. | |
| 6 | I thought there was too much inconsistency in this system. | |
| 7 | I would imagine that most people would learn to use this system very quickly. | |
| 8 | I found the system very cumbersome to use. | |
| 9 | I felt very confident using the system. | |
| 10 | I needed to learn a lot of things before I could get going with this system. | |

**Scoring**: for odd items (1,3,5,7,9), score = rating − 1. For even items (2,4,6,8,10),
score = 5 − rating. Sum all ten scores, multiply by 2.5. Result is 0-100.

| Field | Value |
|---|---|
| SUS score | |
| Note | 68 is the historical average; SUS is comparative across studies of the same product, not an absolute pass/fail threshold. |

## Debrief Questions

| Question | Response |
|---|---|
| What was the most frustrating part of this session? | |
| What was the most surprising (positive or negative)? | |
| Is there anything you expected to be able to do that you couldn't? | |
| Anything else you'd like to share? | |

## Findings Roll-Up Table

Severity = frequency × impact × persistence (rate each 1-3, or use your team's existing
severity scale).

| Observation | Participants Affected | Severity | Suspected Cause | Recommended Action | Ticket ID |
|---|---|---|---|---|---|
| | | | | | |
| *Participants missed the "save draft" affordance and lost work* | *3 of 5* | *high (freq 3 × impact 3 × persistence 2)* | *Icon-only button, no label, low contrast* | *Add text label; increase contrast per WCAG 1.4.3* | *UX-142* |

## Accessibility Pass Appendix

### Keyboard-Only Traversal Checklist

- [ ] Every interactive element reachable via Tab in a logical order
- [ ] Focus indicator visible at every stop
- [ ] No keyboard trap (can Tab out of every widget, including modals)
- [ ] All actions triggerable without a mouse (Enter/Space activate controls)
- [ ] Skip-to-content link present and functional

### Screen Reader Pass (per platform)

| Platform | Screen Reader | Pass Notes |
|---|---|---|
| macOS | VoiceOver | |
| Windows | NVDA | |
| Windows | JAWS | |
| Linux | Orca | |

### Zoom and Reflow Checks

- [ ] Content reflows without horizontal scroll at 400% zoom (web: per WCAG 1.4.10)
- [ ] Text remains legible and non-overlapping at 200% text-only zoom
- [ ] No loss of functionality at increased zoom levels

### Reduced-Motion Check

- [ ] Animations respect `prefers-reduced-motion` (or platform equivalent)
- [ ] No essential information conveyed only through motion/animation
