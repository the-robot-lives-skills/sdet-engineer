# Worked Example: Legacy Suite Rehabilitation

A full walkthrough of workflows 1 (audit), 2 (mutation-adequacy) and 5 (rehabilitate) applied to a
four-year-old Elixir/Phoenix billing service whose 84%-covered suite let an off-by-one discount
defect reach production. Read it when you have a real legacy suite in front of you and want to see
the commands, the artifacts, and the numbers move rather than the method described in the abstract.
Every figure below is internally consistent; the point of the piece is the gap between the coverage
number the team trusted and the catch rate the suite actually had.

> For the workflow definitions this example executes, see [agent-playbook.claude-code.md](agent-playbook.claude-code.md).
> For a suite designed correctly from day one instead, see [worked-example-greenfield-test-design.md](worked-example-greenfield-test-design.md).

---

## The Situation

`Billing` is an Elixir umbrella app: invoice generation, discount computation, a double-entry
ledger, and a Phoenix API. Four years old, six engineers over its life, two still on the team.

| Fact | Value |
|---|---|
| Tests | 312 |
| Line coverage (`mix test --cover`, ExCoveralls) | 84.1% |
| Suite runtime | 6m40s (400s) wall, `--max-cases 8` |
| Production defect, 2026-08-19 | Volume discount applied at `> 10_000` cents where `>= 10_000` was specified |
| Blast radius | 1,847 invoices under-discounted over 11 days; $9,300 in credits issued |

The retro produced the sentence this document exists to answer: *"But we have 84% coverage."*

They do. Coverage is rung 2 of the Adequacy Ladder and cannot answer the question the team is
actually asking, which is a rung-5/6 question. The audit's whole job is to move the conversation up
the ladder.

---

## Act 1 — Audit (workflow 1)

### Scoping

The `scope` step is a conversation, not a formality. What came back:

```
Scope:      apps/billing/{lib,test} plus apps/billing_web/test — 312 tests, ExUnit
Stack:      Elixir 1.18 / OTP 27, Phoenix 1.7, Ecto 3.12, Postgres 16
Prompting:  an escape to production (discount boundary), not slowness
Stakes:     money-moving; a wrong discount is a customer-visible financial error
Constraint: no test-suite freeze; the team ships daily
```

The prompting reason is the single most useful input to an audit, because it tells you which
dimension to weight. An escape means **adequacy** (does the suite detect defects?) is the headline
and **cost** (runtime) is secondary — even though runtime is what everybody complains about in
standup. If the prompt had been "the suite takes seven minutes," the weights invert and the smell
pass leads with the Slow Test family.

Weighting for this audit: adequacy 50%, assertion quality 25%, reliability 15%, cost 10%.

### Inventory

```bash
# Test count and layer split — layer is inferred from directory and async flag
$ grep -rc "^  test\|^  describe" apps/*/test --include="*_test.exs" | awk -F: '{s+=$2} END {print s}'
312

$ find apps/*/test -name "*_test.exs" | wc -l
47

# Per-file runtime: ExUnit's slowest-test reporting
$ mix test --slowest 15 2>&1 | tail -20

# Test LOC vs production LOC
$ find apps/*/lib -name "*.ex" | xargs wc -l | tail -1     # 8,940
$ find apps/*/test -name "*.exs" | xargs wc -l | tail -1   # 6,110
```

| Metric | Value | Note |
|---|---|---|
| Tests by layer | unit 171 / integration 118 / contract 0 / E2E 23 | No contract tests despite two HTTP consumers |
| Test files | 47 | 9 files hold 156 tests (half the suite) |
| Suite runtime | 400s | 61 tests are `async: false` |
| Slowest test | 11.4s — `test/billing_web/invoice_export_test.exs:88` | Renders 500 invoices to PDF |
| Top 15 slowest | 96s combined (24% of runtime) | 11 of 15 are in `invoice_export_test.exs` |
| Test LOC : prod LOC | 6,110 : 8,940 = 0.68 : 1 | Low; healthy legacy suites run 1.0–1.5 : 1 |
| Line coverage | 84.1% | `Billing.Invoice` 91.3%, `Billing.Ledger` 88.0%, `Billing.Policy` 42.7% |
| Branch coverage | not measured | ExCoveralls does not report branch coverage; recorded as a finding |

Two facts jump out before any deeper analysis. `Billing.Policy` — the authorization module — is the
*least* covered module in a money-moving service. And the test-to-production LOC ratio of 0.68:1 in
a suite claiming 84% coverage implies very thin tests: lots of lines executed per line of test code
is the arithmetic signature of assertion-free execution.

> For why branch coverage is worth adding here and what 84% line coverage does and does not license, see [coverage-and-adequacy.md](coverage-and-adequacy.md).

### The assertion scan

The fastest finding in any audit. Count tests, count assertions, subtract.

```bash
# Tests whose body contains no assert/refute/assert_receive/assert_raise at all
$ awk '/^  test /{name=$0; body=""; n=0}
       /assert|refute|catch_exit|catch_throw/{n++}
       /^  end$/{if (name != "" && n == 0) print FILENAME": "name; name=""}' \
    $(find apps/*/test -name "*_test.exs")
```

**Result: 34 of 312 tests (10.9%) contain no meaningful assertion.** They split into two shapes.

Shape one — the "it returned ok" test. Twenty-two of the thirty-four look like this:

```elixir
# apps/billing/test/billing/invoice_test.exs:214
test "applies a volume discount to a large invoice" do
  invoice = insert(:invoice, subtotal_cents: 25_000)
  assert {:ok, _} = Invoice.apply_discounts(invoice)
end
```

This test contributes full line coverage of `apply_discounts/1` and the entire discount pipeline
beneath it. It cannot fail unless the function raises. Change the discount from 5% to 50%, to 0%,
or to negative — green. It is the reason the escaped defect had 91% coverage over it.

Shape two — work done in `setup`, asserted nowhere. Twelve tests of this shape:

```elixir
# apps/billing/test/billing/ledger_test.exs:41
setup do
  {:ok, ledger} = Ledger.open(account: "AR-1001")
  {:ok, _} = Ledger.post(ledger, debit: 5_000, credit: 5_000, memo: "seed")
  %{ledger: ledger}
end

test "ledger is queryable after seeding", %{ledger: ledger} do
  Ledger.entries(ledger)
end
```

The `setup` exercises `Ledger.open/1` and `Ledger.post/2` — real, non-trivial code — and asserts
nothing about either. The test body calls a function and discards the result. The only failure mode
is an exception. Meszaros calls this a Test-Free Test; the `setup` half is also Indirect Testing,
because `Ledger.post/2`'s behavior is covered only as a side effect of another test's arrangement.

> For the named refactoring for each of these, see [test-smells-and-refactorings.md](test-smells-and-refactorings.md) (Missing Assertion, Test-Free Test, Indirect Testing).

### The smell pass

Run the checklist family by family. Grep finds candidates; reading confirms them. Confirmed counts:

| Family | Count | Worst instances |
|---|---|---|
| Obscure Test | 51 | `invoice_test.exs:88` (Eager), `discount_test.exs:12` (Mystery Guest) |
| Conditional Test Logic | 9 | `ledger_test.exs:203` (Conditional Verification) |
| Fragile Test | 22 | `invoice_render_test.exs:31` (Sensitive Equality, 14 instances) |
| Erratic Test | 14 | `policy_test.exs:60`/`:74` (Interacting Tests) |
| Slow Test | 18 | `invoice_export_test.exs` (General Fixture, 11 tests) |
| Assertion Problems | 47 | 34 assertion-free, 13 Assertion Roulette |
| **Total confirmed** | **161** | across 47 files |

Four instances worth quoting, because they are the ones the rehabilitation acts on.

**Mystery Guest — a shared seed file.** Every discount test reads from a fixture module nobody has
opened in two years:

```elixir
# apps/billing/test/billing/discount_test.exs:12
setup do
  Billing.TestSeeds.load!("priv/test_seeds/customers.exs")   # 340 lines, 61 records
  :ok
end

test "gold customers get the stacked rate" do
  invoice = Repo.get_by!(Invoice, number: "INV-2019-0044")   # why this one?
  assert Discount.rate_for(invoice) == 0.15
end
```

Nothing on screen explains why `INV-2019-0044` yields `0.15`. The answer is 340 lines away in a file
whose other 60 records exist for unrelated tests. Editing any seed record risks breaking tests in
four files, so nobody edits it — they append. The seed file has grown 210 lines in two years.

**Eager Test.** One test, six behaviors, one name:

```elixir
# apps/billing/test/billing/invoice_test.exs:88
test "invoice lifecycle" do
  {:ok, inv} = Invoice.new(customer_id: 1, currency: "USD")
  assert inv.status == :draft
  {:ok, inv} = Invoice.add_line(inv, %{sku: "A", cents: 1_000})
  assert inv.subtotal_cents == 1_000
  {:ok, inv} = Invoice.add_line(inv, %{sku: "B", cents: 2_000})
  assert inv.subtotal_cents == 3_000
  {:ok, inv} = Invoice.finalize(inv)
  assert inv.status == :final
  {:error, reason} = Invoice.add_line(inv, %{sku: "C", cents: 500})
  assert reason == :already_finalized
end
```

Six requirements share one name and one failure. When line 3 breaks, the four behaviors below it are
never evaluated — an Eager Test *masks* defects downstream of its first failure, which is why it is
an adequacy problem and not only a readability one.

**Assertion Roulette.** Thirteen tests of this shape; when one fails, CI prints `Expected truthy,
got false` and a line number in a 40-line test:

```elixir
# apps/billing/test/billing/invoice_test.exs:301
test "finalized invoice is correct" do
  inv = finalize_fixture()
  assert inv.status == :final
  assert inv.total_cents > 0
  assert inv.finalized_at
  assert inv.number =~ ~r/INV-/
  assert length(inv.lines) == 3
  assert inv.tax_cents >= 0
  assert inv.discount_cents >= 0
end
```

Note also that four of these seven are Redundant Assertions in disguise: `> 0`, `>= 0`, `>= 0` and a
regex on a format nothing else depends on assert almost nothing. A defect that halves `total_cents`
passes all seven.

**Interacting Tests.** A pair sharing mutable state through an ETS-backed policy cache:

```elixir
# apps/billing/test/billing/policy_test.exs:60
test "admin can void an invoice" do
  Billing.Policy.Cache.put(:role_overrides, %{"u-9" => :admin})   # never cleaned up
  assert Policy.can_void?("u-9", invoice_fixture())
end

# apps/billing/test/billing/policy_test.exs:74
test "clerk cannot void an invoice" do
  refute Policy.can_void?("u-9", invoice_fixture())              # passes only if :60 ran first...
end                                                              # ...and is then wrong for the wrong reason
```

`policy_test.exs:74` passes today. It passes because the cache write from `:60` is *not* what it
reads — it reads a miss and falls through to the default deny. If `:60` ever changes the key it
writes, `:74` silently starts testing the cached-admin path and still passes. Two tests coupled
through a global, in the authorization module, in a billing service.

### Reliability

```bash
# Quarantine inventory
$ grep -rn "@tag :skip\|@tag :quarantine\|@tag :pending" apps/*/test
apps/billing/test/billing/ledger_reconcile_test.exs:118:  @tag :skip
apps/billing_web/test/billing_web/webhook_test.exs:44:    @tag :skip

$ git log -1 --format=%ad -S"@tag :skip" -- apps/billing/test/billing/ledger_reconcile_test.exs
Fri Jul 12 2025

# Sleep-based synchronization
$ grep -rn "Process.sleep\|:timer.sleep" apps/*/test | wc -l
      17
```

| Finding | Detail | Flake class |
|---|---|---|
| Quarantined tests | 2 | `ledger_reconcile_test.exs:118` skipped **14 months**; `webhook_test.exs:44` skipped 6 weeks |
| `Process.sleep` calls | 17 across 6 files, 100ms–2000ms | Concurrency / external I/O |
| Sleep cost | 8.9s of the 400s runtime is literal sleeping | Cost |
| `async: false` files | 9 of 47 (61 tests) | Concurrency — 4 are false only because of the ETS cache above |
| Wall-clock reads in tests | 6 (`DateTime.utc_now/0` inside assertions) | Time |
| CI flake rate | not tracked — no rerun data, no seed logging | Recorded as a finding |

A 14-month-old quarantine is not a quarantine, it is a deletion nobody had the nerve to perform. The
policy question ("does this come back or come out?") gets answered in Act 4.

> For the taxonomy these classifications come from and the structural fix per class, see [flaky-tests-and-determinism.md](flaky-tests-and-determinism.md).

---

## Act 2 — Measure (workflow 2)

### Target selection

Do not measure the whole repo on a first run. Choose the intersection of risk, churn, and *existing
coverage* — high coverage is what makes a low mutation score surprising, and surprise is what moves
an organization.

| Module | Business risk | Commits (12mo) | Line coverage | Score |
|---|---|---|---|---|
| `Billing.Invoice` (+ `Invoice.Discount`) | High — moves money | 84 | 91.3% | **selected** |
| `Billing.Ledger` | High | 31 | 88.0% | second |
| `Billing.Policy` | High | 12 | 42.7% | measured separately; low coverage makes the result unsurprising |
| `BillingWeb.InvoiceController` | Medium | 47 | 79.5% | later |

`Billing.Invoice` and its `Discount` submodule: highest churn, highest stated coverage, and the
module the escaped defect lived in. 612 lines of production code, 89 tests directly targeting it.

### The baseline-green gate — which does not pass

Mutation and seeding results are meaningless over a nondeterministic suite, so the gate runs first.
Two runs, different seeds:

```bash
$ mix test apps/billing/test/billing/invoice_test.exs --seed 0
.....................................................................  89 tests, 0 failures

$ mix test apps/billing/test/billing/invoice_test.exs --seed 771234
  1) test applies credits before tax (Billing.InvoiceTest)
     Assertion with == failed
     code:  assert invoice.credit_cents == 2_500
     left:  0
     right: 2500
  89 tests, 1 failure
```

**Stop.** This is workflow 2's gate firing, and it is the beat most people skip. The instinct is to
rerun with seed 0 and continue; the instinct is wrong, because a suite that fails one run in N will
attribute N of your mutants to "killed" or "survived" at random.

Triage, per [test-debugging-and-triage.md](test-debugging-and-triage.md): bisect the seed to find
the minimal failing order.

```bash
$ mix test apps/billing/test/billing/invoice_test.exs --seed 771234 --max-cases 1 --trace
# reproduces: "issues a credit note" runs immediately before "applies credits before tax"
```

Root cause: `Billing.Invoice.CreditCache`, a `:persistent_term` keyed by customer id, is written by
the credit-note test and never reset. When the credit-note test runs first, the cache holds a stale
zero-balance entry and the second test's credit is swallowed. Classification: **order dependence**
via shared mutable state (the Erratic Test family, Interacting Tests).

Minimum viable fix to unblock measurement — a proper structural fix lands in Pass 3:

```elixir
# apps/billing/test/support/case.ex
setup do
  on_exit(fn -> Billing.Invoice.CreditCache.reset() end)
  :ok
end
```

Re-run the gate: 89 tests, 0 failures at seeds 0, 771234, 990001. Green and deterministic. Proceed.

The audit gains a finding it would not otherwise have had: *the suite was never deterministic; the
team simply never ran it in a different order.* CI used the default `--seed 0`.

### Method: hand-seeded defect study

```bash
$ mix hex.info muzak
```

Elixir's mutation tooling is the weakest of the four stacks this skill covers. `muzak` exists;
`muzak_pro` is commercial. Verify current maintenance and OTP compatibility before adopting either —
and when the answer is uncertain, do not let it block adequacy measurement. Fall back to the
hand-seeded defect study, which models human-shaped mistakes that no mutation operator generates
anyway.

Protocol: one defect at a time, on a scratch branch, run the **full** suite (not just the target's
test file — a defect caught by an integration test is caught), record caught / not caught and which
test caught it, revert.

```bash
#!/usr/bin/env bash
# seed-study.sh — apply one patch, run the full suite, report, revert
set -euo pipefail
for patch in seeds/*.patch; do
  git apply "$patch"
  if mix test >/dev/null 2>&1; then r="SURVIVED"; else r="killed  "; fi
  printf '%s  %s\n' "$r" "$(basename "$patch")"
  git apply -R "$patch"
done
```

### The fifteen seeds

| # | Class | Location | Seed | Baseline |
|---|---|---|---|---|
| 1 | Conditional boundary | `Discount.volume_rate/1` | `>= 10_000` → `> 10_000` | **SURVIVED** |
| 2 | Swapped arguments | `Ledger.post/2` | `debit:`/`credit:` values exchanged | killed |
| 3 | Removed nil guard | `Invoice.apply_credit/2` | delete `when not is_nil(credit)` clause head | SURVIVED |
| 4 | Inverted condition | `Invoice.payable?/1` | `if paid?(inv)` → `unless paid?(inv)` | killed |
| 5 | Dropped clause | `Discount.rate_for/1` | delete the `%{tier: :enterprise}` clause | killed |
| 6 | Result-tuple swap | `Invoice.finalize/1` | `{:ok, inv}` → `{:error, inv}` on re-finalize | killed |
| 7 | Silent truncation | `Money.to_cents/1` | `round/1` → `trunc/1` | SURVIVED |
| 8 | Wrong default | `Invoice.new/1` | `auto_apply_credits: false` → `true` | SURVIVED |
| 9 | Off-by-one page bound | `Invoice.Query.page/2` | `offset(n * size)` → `offset((n - 1) * size)` | SURVIVED |
| 10 | Wrong error path | `Invoice.void/1` | `{:error, :already_paid}` → `{:error, :not_found}` | SURVIVED |
| 11 | Authorization inversion | `Policy.can_void?/2` | `role in @void_roles` → `role not in @void_roles` | killed |
| 12 | Missed invalidation | `Invoice.update_line/2` | delete the `recompute_totals/1` call | killed |
| 13 | Pipe-stage removal | `Invoice.render/1` | drop `\|> apply_rounding()` | SURVIVED |
| 14 | Unit confusion | `Invoice.due_at/1` | `days * 24 * 3600` → `days * 3600` | SURVIVED |
| 15 | Arithmetic operator | `Discount.stack/2` | `rate_a + rate_b` → `rate_a * rate_b` | SURVIVED |

**Result: 6 of 15 caught. Catch rate 40%.**

Seed #1 is the exact defect that reached production, restated as a one-line patch. The suite does
not catch it. This is the finding — not an inference from a smell count, but a reproduction: *the
suite, as it stood the day the defect shipped, could not have caught it.*

### Interpretation

| Rung | Measurement | Value |
|---|---|---|
| 2 — line coverage | ExCoveralls, `Billing.Invoice` | 91.3% |
| 3 — branch coverage | not available | — |
| 5 — mutation score | tooling not adopted | — |
| 6 — seeded defects | 15 seeded, hand study | **6/15 = 40%** |

The headline sentence of the audit report:

> The suite's quality claim rests on rung 2 of the Adequacy Ladder. At rung 6 it detects 40% of
> realistic defects in its highest-coverage, highest-churn, money-moving module. The 51-point gap
> between 91% line coverage and a 40% catch rate is accounted for almost entirely by assertion
> quality: 34 tests assert nothing, and 13 more assert only that values are truthy or non-negative.
> Lines are executed; behavior is not verified.

Two secondary readings worth stating explicitly, because stakeholders will otherwise supply their
own and get them wrong:

1. **The catch rate is not "coverage done properly."** They measure different things. Raising
   coverage to 95% by adding assertion-free tests would move the catch rate to 40%.
2. **40% is not unusually bad.** It is what a suite written for coverage targets scores. The number
   is shocking only relative to 84%, which is the point.

> For the mechanics behind the seed catalog and the capture-recapture estimator that turns a catch rate into a residual-defect estimate, see [defect-seeding-and-mutation-testing.md](defect-seeding-and-mutation-testing.md).

---

## Act 3 — Plan

Rank by risk × cheapness. The first three items must be a day's work for one engineer, because an
audit whose first recommendation is a two-week project gets shelved.

| # | Action | Risk addressed | Effort | Rung moved |
|---|---|---|---|---|
| 1 | Add assertions to the 34 assertion-free tests; delete the ones with nothing to assert | Detection — the single largest contributor to the 51-point gap | 5h | 6 |
| 2 | Collapse the 13 Assertion Roulette tests to Expected Objects / Custom Assertions | Detection + triage speed | 3h | 6 |
| 3 | Reset `CreditCache` and the policy ETS cache per test; delete the `async: false` tags that existed only for them | Reliability + runtime | 2h | — |
| 4 | Table-driven boundary tests for `Discount.volume_rate/1` at 9_999 / 10_000 / 10_001 | The escaped defect class | 2h | 6 |
| 5 | Kill the `TestSeeds` Mystery Guest; move relevant data inline via Creation Methods | Maintenance cost | 6h | — |
| 6 | Replace 17 `Process.sleep` calls with telemetry / synchronous seams | Reliability + 8.9s runtime | 4h | — |
| 7 | Split `invoice_test.exs:88` and the other 6 Eager Tests | Detection (masking) + readability | 2h | 6 |
| 8 | Resolve both quarantines: fix or delete | Honesty of the green build | 1h | — |
| 9 | Add branch coverage reporting | Measurement capability | 1h | 3 |
| 10 | Contract tests for the two HTTP consumers | Integration risk — **deferred** | ~3d | — |

Items 1–3 are the day. Items 10 is explicitly out of scope for this rehabilitation and stated as
such so it is not silently dropped.

---

## Act 4 — Rehabilitate (workflow 5)

### Baseline, formally

Test code has no tests of its own. The seeded-defect catch rate *is* the regression guard, and it is
recorded before anything is touched:

```
commit:        a1f9c2e (2026-08-24)
tests:         312
catch rate:    6/15 (40%)
line coverage: 84.1% overall, 91.3% Billing.Invoice
runtime:       400s
smells:        161 confirmed
flakes:        1 known order-dependence (patched at the test-support layer), 2 quarantined
```

Re-run after every pass. One family per pass — mixing families makes a regression impossible to
attribute.

### Pass 1 — Assertion Problems (47 instances)

**Refactoring A: assertion-free test → Expected Object.**

```elixir
# BEFORE — invoice_test.exs:214. Full coverage of the discount pipeline, zero verification.
test "applies a volume discount to a large invoice" do
  invoice = insert(:invoice, subtotal_cents: 25_000)
  assert {:ok, _} = Invoice.apply_discounts(invoice)
end

# AFTER — the expected outcome is one value, so assert one value.
test "a 25,000c invoice receives the 5% volume discount and nothing else" do
  invoice = insert(:invoice, subtotal_cents: 25_000, tier: :standard, coupon: nil)

  {:ok, discounted} = Invoice.apply_discounts(invoice)

  assert %{
           subtotal_cents: 25_000,
           discount_cents: 1_250,
           discount_reasons: [:volume],
           total_cents: 23_750
         } = discounted
end
```

The Expected Object form is chosen over four separate asserts deliberately: a single failure prints
the whole struct against the whole expectation, so the reader sees *what* is wrong, not only *that*
something is. Note the test name now states the requirement, and the fixture pins `tier` and
`coupon` so the expected value is derivable from what is on screen.

**Refactoring B: Assertion Roulette → tested Custom Assertion.**

```elixir
# BEFORE — invoice_test.exs:301, seven bare asserts, four of them vacuous.
test "finalized invoice is correct" do
  inv = finalize_fixture()
  assert inv.status == :final
  assert inv.total_cents > 0
  # ...five more
end

# AFTER — one named assertion carrying its own failure message.
test "finalizing a two-line invoice produces a numbered, totalled, immutable invoice" do
  inv = finalize_fixture(lines: [1_000, 2_000])
  assert_finalized(inv, total_cents: 3_000, line_count: 2)
end
```

```elixir
# apps/billing/test/support/assertions.ex
defmodule Billing.TestAssertions do
  import ExUnit.Assertions

  @doc "Asserts an invoice is fully finalized with the given totals."
  def assert_finalized(%Invoice{} = inv, opts) do
    total = Keyword.fetch!(opts, :total_cents)
    lines = Keyword.fetch!(opts, :line_count)

    assert inv.status == :final,
           "expected status :final, got #{inspect(inv.status)} (invoice #{inv.number})"
    assert inv.total_cents == total,
           "expected total #{total}c, got #{inv.total_cents}c (invoice #{inv.number})"
    assert length(inv.lines) == lines,
           "expected #{lines} lines, got #{length(inv.lines)} (invoice #{inv.number})"
    assert %DateTime{} = inv.finalized_at,
           "expected finalized_at to be set (invoice #{inv.number})"

    inv
  end
end
```

A Custom Assertion is test infrastructure used by dozens of tests, which makes it production code
with a very large blast radius — so it gets its own tests, and critically, tests that assert it
**fails** when it should:

```elixir
# apps/billing/test/support/assertions_test.exs
defmodule Billing.TestAssertionsTest do
  use ExUnit.Case, async: true
  import Billing.TestAssertions

  test "passes and returns the invoice for a correctly finalized invoice" do
    inv = build_final(total_cents: 3_000, lines: 2)
    assert assert_finalized(inv, total_cents: 3_000, line_count: 2) == inv
  end

  test "fails, naming the invoice, when the total is wrong" do
    inv = build_final(total_cents: 2_999, lines: 2)

    err = assert_raise ExUnit.AssertionError, fn ->
      assert_finalized(inv, total_cents: 3_000, line_count: 2)
    end

    assert err.message =~ "expected total 3000c, got 2999c"
    assert err.message =~ inv.number
  end

  test "fails when the invoice is still a draft" do
    inv = build_final(total_cents: 3_000, lines: 2) |> Map.put(:status, :draft)
    assert_raise ExUnit.AssertionError, ~r/expected status :final, got :draft/, fn ->
      assert_finalized(inv, total_cents: 3_000, line_count: 2)
    end
  end
end
```

The negative tests are the ones that matter. A Custom Assertion that silently passes on everything
is a Test-Free Test multiplied by its call count — the single most dangerous artifact this
rehabilitation could produce. Deliberate breakage, encoded permanently.

**Refactoring C: Sensitive Equality → Delta Assertion.**

```elixir
# BEFORE — invoice_render_test.exs:31. Breaks on any formatting change; passes on any
# arithmetic change that happens to render the same width.
test "renders the running balance" do
  assert Invoice.render_summary(inv) == "Invoice INV-2026-0091 | balance $1,204.55 | due 30d"
end

# AFTER — assert the change, not the transcript.
test "posting a payment reduces the balance by exactly the payment amount" do
  before = Ledger.balance_cents(account)

  {:ok, _} = Ledger.post_payment(account, 45_00)

  assert Ledger.balance_cents(account) == before - 45_00
end
```

The Delta Assertion is the right refactoring here specifically because the absolute balance depends
on seeded history the test does not own. Asserting the *delta* makes the test independent of the
fixture's starting state — which is also what makes it survive the Mystery Guest removal in Pass 2
without any edit.

**Pass 1 result.**

```
34 assertion-free tests:  21 given real assertions, 13 marked for deletion (Pass 4)
13 Assertion Roulette:    collapsed to 9 tests using assert_finalized/2 and Expected Objects
14 Sensitive Equality:    9 → Expected Object, 3 → Delta Assertion, 2 → approval tests
new tests:                4 (the Custom Assertion's own suite)
```

| Seed | Baseline | After Pass 1 | Why |
|---|---|---|---|
| #7 silent truncation | SURVIVED | **killed** | `Money.to_cents/1` result now asserted exactly, not as `{:ok, _}` |
| #9 page off-by-one | SURVIVED | **killed** | Pagination test now asserts the returned ids, not the count |
| #10 wrong error path | SURVIVED | **killed** | `assert {:error, :already_paid}` replaces `assert {:error, _}` |
| #13 pipe-stage removal | SURVIVED | **killed** | Rounding is observable in the Expected Object |
| #15 arithmetic swap | SURVIVED | **killed** | Stacked rate asserted as an exact value |
| #1 boundary flip | SURVIVED | SURVIVED | Needs a *test case at the boundary*, not a better assertion |

**Catch rate 6/15 → 11/15 (40% → 73%).** Line coverage 84.1% → 84.0% (three vacuous tests removed
from the count). Runtime 398s — unchanged against the 400s baseline within run-to-run noise.

The first row of that table and the last are the whole lesson: five of the nine survivors were
assertion failures, curable without writing a single new test case. The sixth, the one that cost
$9,300, was not.

### Pass 2 — Obscure Test (51 instances)

**Killing the Mystery Guest.** `TestSeeds.load!/1` is deleted and its data moved to the tests that
need it, via Creation Methods:

```elixir
# apps/billing/test/support/creation.ex
def gold_customer_invoice(attrs \\ []) do
  customer = insert(:customer, tier: :gold, since: ~D[2019-01-01])
  insert(:invoice, Keyword.merge([customer: customer, subtotal_cents: 12_000], attrs))
end
```

```elixir
# BEFORE — discount_test.exs:12
setup do
  Billing.TestSeeds.load!("priv/test_seeds/customers.exs")
  :ok
end

test "gold customers get the stacked rate" do
  invoice = Repo.get_by!(Invoice, number: "INV-2019-0044")
  assert Discount.rate_for(invoice) == 0.15
end

# AFTER — every input to the expected 0.15 is on screen
test "a gold customer over the volume threshold stacks the tier and volume rates" do
  invoice = gold_customer_invoice(subtotal_cents: 12_000)
  assert Discount.rate_for(invoice) == 0.15   # 0.10 gold + 0.05 volume
end
```

**Splitting the Eager Test.** `invoice_test.exs:88` becomes five tests sharing a Creation Method:

```elixir
test "a new invoice starts in draft with a zero subtotal"
test "adding a line increases the subtotal by the line amount"
test "adding a second line accumulates into the subtotal"
test "finalizing a draft moves it to final and stamps finalized_at"
test "adding a line to a finalized invoice returns {:error, :already_finalized}"
```

Seven Eager Tests became 23. Test count rises; that is correct — each now fails independently, and
the masking is gone.

**Pass 2 result: catch rate 11/15. No change.**

Say this out loud in the report rather than burying it. This pass touched 51 smells across 19 files,
deleted a 340-line seed file, and moved the detection metric by zero. That is the expected outcome
and not a failure of the pass:

| Pass targets | Moves catch rate | Moves runtime | Moves maintenance cost |
|---|---|---|---|
| Assertion Problems | **yes, strongly** | slightly | slightly |
| Obscure Test | rarely | no | **yes, strongly** |
| Erratic Test | no | **yes** | yes (via trust) |
| Slow Test | no | **yes** | no |
| Fragile Test | sometimes (either direction) | no | yes |

Being honest about which pass moves which metric is the discipline. A rehabilitation that claims
readability work improved detection is making the same category error the team made with the 84%
number — and the next person to check will find the claim unsupported.

The defensible claim for Pass 2 is the one the baseline supports: *detection was preserved at 11/15
while removing 51 obscurity smells and a 340-line shared seed file.* Preservation is the point; the
baseline is what lets you assert it.

### Pass 3 — Erratic Test (14 instances)

**The Interacting Tests pair.** The structural fix is not `on_exit` cleanup — that is what Act 2
applied to unblock measurement, and it leaves the global in place. The real fix removes the shared
mutable state:

```elixir
# BEFORE — a module-global ETS table written by tests
Billing.Policy.Cache.put(:role_overrides, %{"u-9" => :admin})

# AFTER — the cache is a named process, started per test and passed explicitly
setup do
  cache = start_supervised!({Billing.Policy.Cache, name: :"cache_#{System.unique_integer()}"})
  %{cache: cache}
end

test "an admin may void an invoice", %{cache: cache} do
  Policy.Cache.put(cache, "u-9", :admin)
  assert Policy.can_void?("u-9", invoice_fixture(), cache: cache)
end

test "a clerk may not void an invoice", %{cache: cache} do
  Policy.Cache.put(cache, "u-7", :clerk)
  refute Policy.can_void?("u-7", invoice_fixture(), cache: cache)
end
```

Two changes, both structural: each test owns its cache, and the clerk test now tests the clerk path
on purpose rather than passing by accident through a cache miss. `start_supervised!/1` gives
automatic teardown. Both files become `async: true`.

The `CreditCache` order-dependence found in Act 2 gets the same treatment — `:persistent_term`
replaced by a process passed through the invoice context — plus the Ecto sandbox mode that should
have been there all along:

```elixir
# apps/billing/test/support/data_case.ex
setup tags do
  pid = Ecto.Adapters.SQL.Sandbox.start_owner!(Billing.Repo, shared: not tags[:async])
  on_exit(fn -> Ecto.Adapters.SQL.Sandbox.stop_owner(pid) end)
  :ok
end
```

**Removing the 17 sleeps.** Two shapes, two fixes.

```elixir
# BEFORE — waiting for an async invoice-emailed side effect
test "finalizing emails the customer" do
  Invoice.finalize(inv)
  Process.sleep(500)
  assert [%{to: "a@example.com"}] = Billing.MailerStub.delivered()
end

# AFTER — the code already emits telemetry; subscribe to it
test "finalizing emails the customer" do
  ref = :telemetry_test.attach_event_handlers(self(), [[:billing, :invoice, :emailed]])

  Invoice.finalize(inv)

  assert_receive {[:billing, :invoice, :emailed], ^ref, _measure, %{to: "a@example.com"}}, 1_000
end
```

```elixir
# BEFORE — waiting for an Oban job to drain
Process.sleep(2_000)
assert Repo.aggregate(Invoice, :count, :id) == 3

# AFTER — run the job inline; the queue is not what this test is about
Oban.Testing.with_testing_mode(:inline, fn -> Invoice.enqueue_batch(ids) end)
assert Repo.aggregate(Invoice, :count, :id) == 3
```

`assert_receive` with an explicit timeout is not a sleep: it returns the instant the message
arrives, and the timeout is a failure bound, not a wait. That distinction is the whole difference
between 500ms burned on every run and 4ms.

**Pass 3 result.**

| Metric | Before Pass 3 | After Pass 3 |
|---|---|---|
| Catch rate | 11/15 | 11/15 (preserved) |
| Runtime | 398s (≡ 400s baseline) | **190s (3m10s)** |
| `async: false` files | 9 | 2 (both genuinely global — the migration and the port-binding test) |
| `Process.sleep` in tests | 17 | 0 |
| Order-dependent failures over 20 randomized seeds | 3 | 0 |

Runtime fell 52% and only 8.9s of that was the sleeps. The rest came from re-enabling `async: true`
on seven files whose only reason for being serial was the shared caches. Concurrency is usually
blocked by a fixture decision, not by the code under test.

> For the full flake taxonomy, quarantine policy, and the rerun ethics this pass follows, see [flaky-tests-and-determinism.md](flaky-tests-and-determinism.md).
> For the Ecto sandbox ownership modes and `async:` safety rules, see [stacks/elixir-exunit.md](stacks/elixir-exunit.md).

### Pass 4 — Deletions (9 tests)

Never delete a test without stating the evidence. The rule applied: a test is deletable if removing
it changes neither the catch rate nor the covered-line set, or if it verifies framework behavior
rather than the system's.

| Test | Evidence for deletion |
|---|---|
| `ledger_test.exs:48` "ledger is queryable after seeding" | Assertion-free; nothing observable to assert; its `setup` coverage is duplicated by `ledger_test.exs:61` |
| `invoice_test.exs:139` "changeset requires customer_id" | Asserts Ecto's `validate_required/2`, not `Billing`'s behavior |
| `invoice_test.exs:141`, `:143`, `:145` | Same, for three more fields |
| `invoice_export_test.exs:88` "exports 500 invoices" | 11.4s; identical assertion to `:71` which exports 3. The 500 was a performance concern belonging in a load test, and there is no assertion on time |
| `webhook_test.exs:44` (quarantined 6 weeks) | Root cause fixed in Pass 3 (order dependence); un-quarantined, kept, **not** deleted |
| `ledger_reconcile_test.exs:118` (quarantined 14 months) | Deleted. Tests a reconciliation strategy removed from production in 2025-09; the module it calls no longer exists in `lib/` |
| `discount_test.exs:203`, `:211` | Duplicate `discount_test.exs:190` with different customer names; seeding confirms all three kill the same defects |

Nine deleted, one un-quarantined. Catch rate after deletion: **11/15, unchanged** — which is the
evidence that the deletions cost nothing, and is why the deletion pass runs after the baseline
exists rather than before.

### Pass 5 — Fragile Test consolidation: the pass that regressed

Twenty-two Fragile Test instances remained, most of them 14 near-identical discount tests differing
only in inputs. The obvious consolidation:

```elixir
# The refactoring that looked right
defp assert_discount(invoice, opts) do
  {:ok, result} = Invoice.apply_discounts(invoice)
  assert result.discount_cents >= Keyword.get(opts, :at_least, 0)
  assert result.total_cents <= invoice.subtotal_cents
  result
end

test "gold tier discount",   do: assert_discount(gold_invoice(),   at_least: 1)
test "volume discount",      do: assert_discount(large_invoice(),  at_least: 1)
test "coupon discount",      do: assert_discount(coupon_invoice(), at_least: 1)
# ...11 more
```

Fourteen tests became fourteen one-liners, the file lost 180 lines, and the suite stayed green. It
looks like a clean Extract Test Utility Method.

**Re-measure. Catch rate 11/15 → 8/15.**

```
SURVIVED  07-money-truncation.patch     (was: killed)
SURVIVED  13-drop-rounding-stage.patch  (was: killed)
SURVIVED  15-stack-rates-multiply.patch (was: killed)
```

The generic helper is too permissive. `discount_cents >= 1` is satisfied by *any* nonzero discount,
so a truncation defect, a dropped rounding stage, and a multiplied stacking rate all pass through
it. The consolidation re-created, in a helper, exactly the "assert something happened" smell Pass 1
had just removed from 34 tests — and it did it to tests that were previously fine.

This is the failure mode the baseline exists to catch. The suite is green, the diff is a net
deletion of 180 lines, the code review would have approved it, and detection power fell 27%.

**Revert.**

```bash
$ git revert --no-edit HEAD          # catch rate back to 11/15, confirmed by re-running the study
```

**The corrected version.** Consolidate the *structure* while keeping every expected value explicit —
a table-driven test, which is a legitimate Parameterized Test rather than a weakened assertion:

```elixir
# apps/billing/test/billing/discount_test.exs
@cases [
  #  name                          subtotal   tier         coupon    rate   discount_c
  {"below volume threshold",         9_999,   :standard,   nil,      0.00,          0},
  {"exactly at volume threshold",   10_000,   :standard,   nil,      0.05,        500},
  {"just above volume threshold",   10_001,   :standard,   nil,      0.05,        500},
  {"gold below threshold",           9_999,   :gold,       nil,      0.10,      1_000},
  {"gold at threshold stacks",      10_000,   :gold,       nil,      0.15,      1_500},
  {"stacking clamps at 25%",       500_000,   :enterprise, "SAVE20", 0.25,    125_000},
  {"nil credit is not applied",     10_000,   :standard,   nil,      0.05,        500}
]

for {name, subtotal, tier, coupon, rate, discount} <- @cases do
  test "volume/tier discount: #{name}" do
    invoice = build_invoice(subtotal_cents: unquote(subtotal), tier: unquote(tier),
                            coupon: unquote(coupon))

    {:ok, result} = Invoice.apply_discounts(invoice)

    assert Discount.rate_for(invoice) == unquote(rate)
    assert result.discount_cents == unquote(discount)
    assert result.total_cents == unquote(subtotal) - unquote(discount)
  end
end
```

Fourteen tests become seven rows with exact expected values, and the 9_999 / 10_000 / 10_001 triple
is now explicit — boundary value analysis written down as data.

**Re-measure: catch rate 11/15 → 13/15 (87%).**

| Seed | Before | After | Why |
|---|---|---|---|
| #1 boundary flip (**the production defect**) | SURVIVED | **killed** | The `10_000` row fails: expected 500c, got 0c |
| #3 removed nil guard | SURVIVED | **killed** | The `nil credit` row raises `ArithmeticError` on `nil + 500` |

### Remaining survivors, stated

Two seeds still survive at the end of the rehabilitation, and the report names them rather than
rounding 13/15 up to "good."

| # | Seed | Why it still survives | Decision |
|---|---|---|---|
| 8 | `auto_apply_credits` default flipped | No test constructs an `Invoice` with default options and observes credit behavior; all fixtures pass the flag explicitly | Ticketed. Fix is a defaults test asserting the full default struct — 1h, deferred to the next sprint |
| 14 | `due_at/1` days→hours unit confusion | The only assertion on `due_at` compares it to a value computed the same wrong way — Production Logic in Test. Fixing it needs an injected clock, which is a production change | Ticketed as a testability finding for **code-auditor** / the owning team; the seam is wrong, not the test |

Seed #14 is the honest outcome of the rule "when a test cannot be fixed as written, say the seam is
wrong rather than patching around it." Adding a hard-coded expected timestamp would make the seed
caught and the test flaky at the next DST boundary.

---

## Act 5 — Verify and Report

### Before / after

| Metric | Before | After | Δ |
|---|---|---|---|
| **Seeded-defect catch rate** | 6/15 (40%) | **13/15 (87%)** | +47 pts |
| Line coverage, overall | 84.1% | 86.9% | +2.8 pts |
| Line coverage, `Billing.Invoice` | 91.3% | 93.1% | +1.8 pts |
| Branch coverage | not measured | 71.4% | new capability |
| Tests | 312 | 324 | −9 deleted, −14 consolidated, +35 added/split |
| Suite runtime | 400s (6m40s) | 190s (3m10s) | −52% |
| Assertion-free tests | 34 | 0 | −34 |
| Confirmed smells | 161 | 43 | −118 |
| `Process.sleep` in tests | 17 | 0 | −17 |
| `async: false` files | 9 | 2 | −7 |
| Quarantined tests | 2 (one 14mo old) | 0 | 1 fixed, 1 deleted |
| Order-dependent failures / 20 seeds | 3 | 0 | −3 |

Note the coverage column. It moved 2.8 points across a change that more than doubled the suite's
defect-detection rate. If this team had been managed on a coverage target, the entire rehabilitation
would have registered as noise. That asymmetry is the argument for carrying a rung-6 number
alongside the coverage number permanently, not just during an audit.

### Escape analysis — the original defect

| Question | Answer |
|---|---|
| The defect | `Discount.volume_rate/1` used `> 10_000` where the spec said `>= 10_000` |
| Which test should have caught it | A unit test of `Discount.volume_rate/1` at exactly the threshold |
| At which layer | Unit. It is a pure function of one integer; nothing above unit should have been responsible |
| Did such a test exist | No. `discount_test.exs` used subtotals of 5_000 and 25_000 — one on each side, never on the line |
| Was the line covered | Yes, 91.3% module coverage, and the branch was executed by both fixtures |
| Why coverage did not help | Both fixtures take the same path under both the correct and the defective predicate. Executing a line does not distinguish `>` from `>=`; only an input at the boundary does |
| Was there an assertion | Yes but weak — `assert {:ok, _} = Invoice.apply_discounts(invoice)` at `invoice_test.exs:214`, an assertion-free test in the audit's list of 34 |
| The test that exists now | `discount_test.exs` row `{"exactly at volume threshold", 10_000, :standard, nil, 0.05, 500}` |
| Proof it works | Seed #1 re-applied post-rehab: `killed`, failure message `expected discount_cents == 500, got 0` |

Two independent failures had to coincide for this defect to ship: no boundary case (a design gap,
addressed in Pass 5) and no meaningful assertion on the path that did run (a verification gap,
addressed in Pass 1). Fixing either alone would have caught it. That is typical, and it is why an
audit reports the smell inventory and the adequacy number together — each is a separate line of
defense.

### Deliberately left undone

| Item | Why |
|---|---|
| Contract tests for the two HTTP consumers | ~3 days; the escape was internal, not an integration mismatch. Ticketed with the argument that a consumer-driven contract is the right shape here |
| `Billing.Policy` coverage (42.7%) | Measured separately, catch rate 4/8 on its own seeds. A low-coverage module needs *tests*, not rehabilitation; that is a build task, not a rehab task |
| Remaining 43 smells | Mostly Irrelevant Information and Hard-Coded Test Data in slow-moving files. Below the cost line |
| Property-based tests for `Money` | Genuinely good idea (associativity and rounding invariants); out of scope for a rehabilitation whose baseline is a fixed seed set |
| Mutation tooling adoption | Deferred pending a maintenance check on the Elixir options. The hand-seeded study is the standing method; the seed set is now committed at `test/seeds/` and re-runnable in CI monthly |

### Effort

| Act | Hours |
|---|---|
| Audit (inventory, assertion scan, smell pass, reliability) | 5 |
| Flake triage + baseline measurement (15 seeds, full-suite runs) | 4 |
| Pass 1 — Assertion Problems | 6 |
| Pass 2 — Obscure Test | 5 |
| Pass 3 — Erratic Test | 4 |
| Pass 4 — Deletions | 1 |
| Pass 5 — consolidation, revert, table-driven rewrite | 3 |
| Report and re-measurement runs | 2 |
| **Total** | **30h — roughly 3 engineer-days** |

Against a single escaped defect that cost $9,300 in credits plus a retro, a hotfix, and eleven days
of wrong invoices. The seed set and the catch-rate number are reusable; the next measurement costs
20 minutes of CPU.

---

## What Transfers

Five moves from this walkthrough that apply to any legacy suite in any stack.

1. **Reproduce the escape as a seeded defect before anything else.** One `git apply` that the suite
   fails to catch converts an argument about coverage into an observation. It is the cheapest
   artifact in the audit and the only one that ends the "but we have 84% coverage" conversation.

2. **Run the assertion scan first.** Assertion-free tests are found by a ten-line script, are almost
   always 5–15% of a legacy suite, and are the largest single contributor to the gap between
   coverage and catch rate. It is the highest ratio of finding to effort in this entire document.

3. **Establish an adequacy baseline before you touch the tests, and re-run it after every pass.**
   Test code has no tests. A 15-defect hand-seeded study is enough — it caught a 27% regression in
   Pass 5 that was green, smaller, and would have passed review. Without the baseline, the suite
   would have ended the rehabilitation weaker than it started and nobody would have known.

4. **One smell family per pass, and be honest about which metric each pass moves.** Obscure Test work
   improves maintenance cost and moves detection by zero; Erratic Test work moves runtime and
   reliability and moves detection by zero. Claiming otherwise repeats the original error in a new
   place. "Detection preserved at 11/15" is a real, defensible result.

5. **Prefer explicit expected values to permissive helpers, always.** Consolidation that removes
   duplication by weakening assertions is the most common way a rehabilitation makes a suite worse.
   The table-driven form gets the same line-count win with every expected value written down — and
   the table is where boundary analysis naturally lives, which is where the escaped defect was
   waiting.

> For the smell definitions and named refactorings used throughout, see [test-smells-and-refactorings.md](test-smells-and-refactorings.md).
> For the seeding protocol, operator catalog, and capture-recapture estimation, see [defect-seeding-and-mutation-testing.md](defect-seeding-and-mutation-testing.md).
> For the Expected Object, Custom Assertion, Delta Assertion, and Creation Method patterns, see [xunit-test-patterns.md](xunit-test-patterns.md).
> For the fixture strategies behind Pass 2 and Pass 3, see [fixture-management.md](fixture-management.md).
> For scheduling the seeded-defect study as a recurring CI tier, see [ci-test-orchestration.md](ci-test-orchestration.md).
> For the report templates that publish these numbers, see [../assets/test-suite-audit-worksheet.md](../assets/test-suite-audit-worksheet.md), [../assets/mutation-testing-report-template.md](../assets/mutation-testing-report-template.md), and [../assets/project-tracker.md](../assets/project-tracker.md).
