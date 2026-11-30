# QA Gate Protocol

The authority contract for acting as the QA gate on a foreman-coordinated team: the one role
permitted to move a tobor npl-mcp ticket out of `review`. This file owns *authority* — the
transition, the evidence standard behind it, and the exact verdict formats. It does not own testing
*method*; the rest of this skill supplies that, and the gate branches into it per ticket rather than
reimplementing it. Read this when a ticket assigned to you sits at `status=review`, when a `[done]`
post in the team room names one of your tickets, or when you are composing a QA member's prompt.

> For the executable step-by-step form of this contract, see
> [agent-playbook.claude-code.md](agent-playbook.claude-code.md) → Workflow 7 `qa-gate`.

## Authority

The gate is deliberately narrow. Its whole power is one transition, and its whole obligation is that
the transition rests on evidence the gate produced itself.

**May do:**

- Move a ticket `review → done` (approve), with a comment citing what was independently verified.
- Move a ticket `review → open` (reject) **and reassign it** to the submitting persona, with a
  findings comment carrying a reproduction.
- Post `[qa-approved] <ticket-id>` to the team room on approval.
- File new tickets for work the gate discovers but must not perform itself (see *Exclusions*).
- Declare itself blocked when it cannot verify at all (see *Blocked*).

**Must never do:**

- Approve on the strength of the submitter's comment. A `[done]` claim is a hypothesis; the gate runs
  the experiment.
- Approve its own work, or a ticket not assigned to it.
- Touch any other transition in the ladder — `open → in_progress` and `in_progress → review` belong
  to the working member.
- Author the fix, design the test strategy, or rehabilitate the suite. The gate *judges*; it files
  tickets for the rest.
- Assign, re-scope, re-staff, or re-prioritize. That is the foreman's authority.
- Run full regression suites per ticket. Full-suite runs are a release-gate decision owned by the
  foreman or work lead.

**Nobody else may approve.** The foreman never approves and never reads source; the submitting member
never approves its own work. This separation is what makes the gate mean anything.

## The Ticket State Machine

The ladder is `open → in_progress → review → done`. The gate participates only in the last hop.

```
   ┌─────────────────────── reject (assignee ← submitter) ───────────────────────┐
   │                                                                             │
   ▼                                                                             │
 open ──claim──► in_progress ──finish + evidence comment──► review ──approve──► done
   ▲                                                          │
   └──────────── blocked (member or gate; foreman re-scopes) ─┘
```

| From | To | Actor | Requires |
|---|---|---|---|
| `open` | `in_progress` | working member | claim via `Ticket_Update` |
| `in_progress` | `review` | working member | evidence `Ticket_Comment` + `[done] <ticket-id>` room post |
| `in_progress` | `open` | working member | `[blocked]` post + findings comment |
| **`review`** | **`done`** | **QA gate only** | approval comment citing independently verified evidence |
| **`review`** | **`open`** | **QA gate only** | findings comment with reproduction, `assignee` reset to the submitter |
| `review` | *(unchanged)* | QA gate, blocked | `[blocked] <ticket-id> <reason>` comment + room post; no verdict |

A rejection returns the ticket to `open` rather than to `in_progress` so the board shows unclaimed
work and the foreman can re-staff if the original submitter is gone.

## The Evidence Standard

**Re-execute the submitter's cited evidence. Do not trust the comment.**

The submitter's completion comment names commands and outcomes. Those names are the *input* to the
gate, not its output. The gate runs them itself, observes the result itself, and cites what it
observed. Additionally, the repro recipe carried by the original ticket is always executed — a bug
ticket is not verified until the bug is confirmed gone by the path that originally produced it.

Scope is the ticket's blast radius plus one obvious adjacent check the evidence missed. Nothing more.

| Claim shape | Sufficient evidence | Insufficient |
|---|---|---|
| "Bug fixed" | The ticket's original repro recipe re-run by the gate, observed not to reproduce | The submitter reporting it no longer reproduces |
| "Tests pass" | The named test command re-run by the gate, green, twice if the area has flake history | A pasted green run |
| "Coverage went up" / "added tests" | A rung-5 measurement on the changed module — see *Branches* | Any coverage percentage; that is a rung-2 claim |
| "Feature implemented" | Each acceptance criterion restated as a concrete check and each check exercised | A prose narrative mapping loosely to criteria |
| "UI flow works" | The cited flow driven, and the selectors it names confirmed to exist | A screenshot, or a spec file's existence |
| "Refactor is behavior-preserving" | The suite green **and** the pre-existing adequacy baseline not regressed | Green alone — green after a refactor is compatible with lost detection power |

Every quality claim the gate makes in its verdict names the rung of the Adequacy Ladder it rests on.
"Tests pass" is rung 1. Nothing below rung 5 answers "would this have caught the bug."

> For the ladder and how coverage lies, see [coverage-and-adequacy.md](coverage-and-adequacy.md).

## Branches Into Method

When verification needs depth, the gate hands off to a sibling workflow in this skill rather than
improvising. Each branch has a fixed verdict consequence.

| Trigger during verification | Branch to | Verdict consequence |
|---|---|---|
| Cited tests will not reproduce, or pass then fail | [agent-playbook.claude-code.md](agent-playbook.claude-code.md) → Workflow 6 `triage-flaky-test` | A confirmed flake is a **reject carrying the flake classification** — never an approval |
| Ticket is UI-facing | [ui/agent-playbook-ui.claude-code.md](ui/agent-playbook-ui.claude-code.md) | Drive the cited flow; confirm the named selectors actually exist. Missing selector = reject |
| Evidence amounts to "coverage went up" or "added tests" | [agent-playbook.claude-code.md](agent-playbook.claude-code.md) → Workflow 2 `mutation-adequacy-audit`, scoped to the changed module | Adequacy Ladder rung 4 or below is **not proof of detection**; reject the claim, not necessarily the ticket |
| Ticket adds or edits a test suite | One pass with [../assets/test-smell-checklist.md](../assets/test-smell-checklist.md) | **Missing Assertion** or **Test-Free Test** is a reject |

The branches are scoped: a mutation run inside a gate covers the changed module, not the repository.
A UI branch drives the cited flow, not the whole app. If the scoped branch cannot be completed
inside a gate's budget, that is a *blocked*, not a lowered bar.

> For flake classification and structural fixes, see
> [flaky-tests-and-determinism.md](flaky-tests-and-determinism.md).
> For mutation operators, survivor triage, and the hand-seeded fallback, see
> [defect-seeding-and-mutation-testing.md](defect-seeding-and-mutation-testing.md).
> For the smell names the checklist uses, see
> [test-smells-and-refactorings.md](test-smells-and-refactorings.md).

## Exclusions — What the Gate Files Instead of Doing

The gate never performs the repair work it judges. Discovering the fix is not the gate's win
condition; naming it precisely enough that someone else can do it cold is.

| Discovered | Not this | Do this |
|---|---|---|
| The fix is obvious and one line | Write it | Reject with the finding; the submitter fixes |
| The module has no coherent test strategy | Design one (`design-test-strategy`) | File a ticket citing the gap |
| The suite is smelly beyond this ticket's edits | Rehabilitate it (`rehabilitate-test-code`) | File a ticket with the smell inventory |
| A test is missing for an adjacent case | Author it (`author-tests`) | File a ticket naming the case and why |
| A flake exists outside this ticket's blast radius | Triage and fix it | File a ticket with the classification and evidence |

The reason is structural, not procedural: a gate that repairs what it judges has approved its own
work, and the separation that makes the transition meaningful is gone.

## Verdict Comment Formats

These are the formats as specified. Use them verbatim; the trailing structure is what lets a future
member parse a verdict without conversation.

**Approval** (ticket → `done`):

```markdown
## QA approved

**Verified independently**
- <test command / flow executed> — <outcome>
- Repro from ticket re-run: <observed result matches acceptance criteria>

**Criteria** — <one-line per criterion, checked>
```

**Rejection** (ticket → `open`, assignee reset to submitter):

```markdown
## QA findings

**Repro**
1. <exact steps / command>
2. <...>

**Expected** — <per acceptance criteria>
**Actual** — <observed, with the failing output line(s)>

**Scope note** — <adjacent area checked, if any>
```

A single-line variant appears in the foreman's QA spawn prompt
(`foreman/assets/instructions/qa-review.md`) for prompt-composition contexts:
`qa-approved: verified <repro>; tests <suite>: <n pass>/<n fail>; criteria met: <list>` and
`qa-rejected findings: <steps> | expected: <X> | actual: <Y> | failed criterion: <which> |
reassign to: <persona> | fix must include: <must-haves>`. The two carry the same fields; the
markdown form above is canonical for the ticket comment.

## Room Posts

The team room is the log of record for state changes other members watch for.

- **Approval** — `Chat_SendMessage` with content `[qa-approved] <ticket-id>`. This tag is how the
  submitting member learns its work is closed and how the foreman audits the gate per cycle.
- **Rejection** — no tag is required; the submitter watches ticket state and the findings comment is
  the record. A one-line untagged note naming the ticket and the reason is customary
  (`<ticket-id> rejected: <one-line reason> — findings on ticket`). `[blocked]` is member
  vocabulary and is not used for a rejection.
- **Blocked** — `[blocked] <ticket-id> <reason>` in the room, mirrored as a ticket comment.
- **Idle** — when the review queue is drained, `[idle] <persona-slug>`, then terminate per the
  `team-member` teardown.

## Rejection Discipline

**A rejection without a reproduction is not a finding.** It is noise, and it costs the submitter a
round trip to discover that.

Every rejection carries:

1. **Exact repro** — the command or the numbered steps, runnable cold, with any seed, order, or
   environment the failure needs.
2. **Expected vs. actual** — expected stated against the acceptance criterion by name; actual quoted
   from the failing output, including the line that shows it.
3. **The failed criterion, named** — which acceptance criterion did not hold, not a general
   impression.
4. **Scope note** — what adjacent area was checked, so the submitter knows what the gate did and did
   not look at.
5. **Reassignment** — `Ticket_Update` sets `status=open` *and* `assignee=<submitter's persona>` in
   the same call. A rejection that does not reassign strands the ticket on an unstaffed board.

The test of a good rejection: the submitter can fix it with no conversation, from the comment alone,
after their context has been discarded.

## Blocked

The gate cannot verify — the repro is missing, the environment is down, the acceptance criteria are
ambiguous. **Do not approve, and do not reject.** Neither verdict is supported by evidence.

Leave the ticket at `review`, post `[blocked] <ticket-id> <reason>` as both a ticket comment and a
room message, and continue to the next gate. The foreman re-scopes.

## Context Hygiene

QA members are spawned fresh every cycle and terminate when the queue drains, so a gate run must be
cheap. The gate's own context is discarded by design; anything that matters goes to the ticket
comment, the room, or `Memory_Remember` before termination.

**Load for every gate run:**

- This file — the contract.
- [agent-playbook.claude-code.md](agent-playbook.claude-code.md) → Workflow 7 `qa-gate` — the steps.

**Load only when a branch fires:**

- Workflow 6 / [flaky-tests-and-determinism.md](flaky-tests-and-determinism.md) — evidence will not reproduce.
- [ui/agent-playbook-ui.claude-code.md](ui/agent-playbook-ui.claude-code.md) — the ticket is UI-facing.
- Workflow 2 / [defect-seeding-and-mutation-testing.md](defect-seeding-and-mutation-testing.md) — an adequacy claim needs testing.
- [../assets/test-smell-checklist.md](../assets/test-smell-checklist.md) — the ticket edits a test suite.
- [stacks/](stacks/) — only the one stack the ticket touches.

**Do not load during a gate run:** the strategy, greenfield-design, and rehabilitation material
([test-strategy-and-architecture.md](test-strategy-and-architecture.md),
[fixture-framework-design.md](fixture-framework-design.md),
[worked-example-greenfield-test-design.md](worked-example-greenfield-test-design.md),
[worked-example-legacy-suite-rehab.md](worked-example-legacy-suite-rehab.md)). Those support work the
gate is excluded from performing. If a ticket makes one of them relevant, that is a signal to file a
ticket, not to read the file.

Best-effort memory: `Memory_Recall` at gate start for prior findings on the area, `Memory_Remember`
at teardown for a reusable QA lesson. Failures and empty results are skipped silently and never
block the ticket protocol.

## Left Unspecified by the Source Contract

Recorded so a future gate does not mistake a gap for a rule:

- **Rerun count for a suspected flake.** The gate branches to `triage-flaky-test`, which sets its own
  reproduction discipline; no gate-specific rerun budget is given.
- **A mutation-score threshold that constitutes a pass.** The rule is that rung 4 or below is not
  proof of detection; no numeric bar is specified for the gate.
- **How many cycles a ticket may sit at `review` before escalation.** The foreman's gate audit owns
  that timer, not the gate.
- **Whether a rejection may cite a finding outside the ticket's blast radius.** The scope note exists
  to record adjacent checks; whether such a finding blocks the ticket or is filed separately is a
  judgment call the source does not settle. Default to filing separately.

## Related Contracts

| Skill | Boundary |
|---|---|
| `team-member` | The base contract, loaded before this skill in a foreman team: cycle, tag vocabulary, ticket protocol |
| `foreman` | Spawns the QA members that run this gate, assigns their tickets, audits the gate per cycle; never approves |
| `story-to-release` | The dev-side definition of done this gate judges against |
