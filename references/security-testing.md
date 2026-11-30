# Security Testing

Turning security requirements into executable, repeatable tests that live in the suite and run in CI: abuse cases, authorization matrices, IDOR, input-validation corpora, auth/session tests, secrets and config checks, the SAST/DAST/SCA/IAST pipeline, dependency and supply-chain gates, and the mandatory regression test for every finding. Read this when you are turning a security requirement, a pentest report, or a bug-bounty submission into something that fails the build when it regresses.

**Scope boundary.** This file is defensive and CI-oriented: it is about proving a control holds, on every commit, forever. Threat modeling — enumerating trust boundaries, ranking attacker capability, deciding what controls a system *needs* — and red-team/exploit-development work belong to **threat-modeler**. This file assumes the threat model already told you what to test.

> For turning identified threats into abuse-case tests, see **threat-modeler** (STRIDE/PASTA output feeds the abuse-case table below).
> For fuzzing parsers, decoders, and deserializers, see [fuzz-testing.md](fuzz-testing.md).
> For consumer-driven contract tests at service boundaries, see [contract-and-integration-testing.md](contract-and-integration-testing.md).
> For where these suites run and how findings gate a merge, see [ci-test-orchestration.md](ci-test-orchestration.md).
> For flake causes when a DAST run is nondeterministic, see [flaky-tests-and-determinism.md](flaky-tests-and-determinism.md).

Requirements source: **OWASP ASVS** (Application Security Verification Standard) — use its leveled requirements (L1 baseline, L2 standard, L3 high-assurance) as the checklist a suite is verified against. Checklist framing for findings: **OWASP Top 10** (web) and **OWASP API Security Top 10**. Neither is reproduced here — cite the control ID (e.g. ASVS V4.1.3, API3:2023) in the test name or comment so a reviewer can trace test-to-requirement.

## Abuse Cases and Misuse Cases

A user story describes what a legitimate user wants. An **abuse case** describes what an attacker wants from the same feature — the negative space the story never states. Misuse cases are the same idea applied to system actors (a service, a batch job) rather than a human.

Derivation rule: for every user story with the shape "As a `<role>`, I want to `<action>` on `<resource>`," write at least three abuse cases:

1. **Identity abuse** — as a different role, or unauthenticated, attempt the same action.
2. **Object abuse** — as the same role, attempt the action on a resource you don't own (IDOR).
3. **Input abuse** — as the correct role and resource, supply an input the story's happy path never considers (oversized, malformed, or control-character payload).

### Worked Example

User story: *"As an account owner, I want to download my invoice PDF by invoice ID."*

```python
# test_invoice_download.py
def test_owner_can_download_own_invoice(client, owner_token, invoice_id):
    """Happy path — establishes the endpoint works before testing abuse."""
    resp = client.get(f"/invoices/{invoice_id}", auth=owner_token)
    assert resp.status_code == 200
    assert resp.headers["content-type"] == "application/pdf"

# Abuse case 1: identity — unauthenticated request
def test_anonymous_cannot_download_invoice(client, invoice_id):
    resp = client.get(f"/invoices/{invoice_id}")
    assert resp.status_code == 401

# Abuse case 2: object — a different owner's token, same invoice ID (IDOR)
def test_other_owner_cannot_download_foreign_invoice(client, other_owner_token, invoice_id):
    resp = client.get(f"/invoices/{invoice_id}", auth=other_owner_token)
    assert resp.status_code in (403, 404)   # pick one convention and assert it everywhere
    assert b"%PDF" not in resp.content       # no partial leak in an error body

# Abuse case 3: input — non-numeric / path-traversal-shaped ID
def test_invoice_id_rejects_path_traversal(client, owner_token):
    resp = client.get("/invoices/../../etc/passwd", auth=owner_token)
    assert resp.status_code in (400, 404)
```

Write these **failing-first**: run them against the endpoint before any authorization check exists, confirm they fail (proving they'd have caught the bug), then implement the check and confirm green. A security test that was never seen red is unverified.

## The Authorization Matrix Test

The highest-value security test most teams don't write. If your system has roles and resources, enumerate the full **(role × resource × action)** grid and assert every cell — including the negative ones. Most suites only test that admins can do admin things; they never assert that a viewer *cannot* delete.

```javascript
// authz-matrix.test.ts
const ROLES = ["anonymous", "viewer", "editor", "owner", "admin"] as const;
const ACTIONS = ["read", "update", "delete", "invite"] as const;

// Explicit grid — new roles/resources fail loudly (undefined lookup) until classified.
const EXPECTED: Record<typeof ROLES[number], Record<typeof ACTIONS[number], number>> = {
  anonymous: { read: 401, update: 401, delete: 401, invite: 401 },
  viewer:    { read: 200, update: 403, delete: 403, invite: 403 },
  editor:    { read: 200, update: 200, delete: 403, invite: 403 },
  owner:     { read: 200, update: 200, delete: 200, invite: 200 },
  admin:     { read: 200, update: 200, delete: 200, invite: 200 },
};

describe.each(ROLES)("role: %s", (role) => {
  test.each(ACTIONS)("%s on project", async (action) => {
    const expected = EXPECTED[role][action];   // throws if grid is incomplete — that's the point
    const resp = await callAs(role, action, "project", fixtureProjectId);
    expect(resp.status).toBe(expected);
  });
});
```

**Generate the grid programmatically** from the same source the authorization code reads (a role-permission table, a policy file, an Ecto/Django permission enum) rather than hand-typing it twice — otherwise the test and the implementation drift from the same wrong assumption. A common pattern: load the permission matrix from the app's own config/policy module, and only hand-author the *expected* grid; a mismatch between "roles the app defines" and "roles the test grid covers" should fail the test suite (not silently skip), which is what makes new roles fail loudly instead of silently inheriting whatever a default branch does.

```elixir
# test/support/authz_matrix_case.ex — fails loudly on unclassified roles/resources
def assert_full_matrix!(roles, resources, actions, expectations) do
  for role <- roles, resource <- resources, action <- actions do
    key = {role, resource, action}
    expected = Map.fetch!(expectations, key)  # KeyError = "you added a role and didn't classify it"
    assert MyApp.Authz.check(role, resource, action) == expected,
           "#{role}/#{resource}/#{action} expected #{expected}"
  end
end
```

Failure mode people get wrong: testing only the "allow" cells. A permission check that fails open (returns `true` on an unhandled role) passes every positive test and is invisible until the matrix test asserts the negative cells too.

## IDOR / Object-Level Authorization

Insecure Direct Object Reference (API1:2023 in the API Top 10) — user A reads or mutates user B's resource by guessing or incrementing an ID. It is usually the single most common finding in a pentest report and the easiest to systematically prevent with a test.

**Generative approach**: don't hand-write one IDOR test per endpoint. Walk the route table, and for every route that takes an ID path parameter, generate a cross-tenant denial test automatically.

```python
# conftest.py / test_idor_generative.py
import re
from myapp.routes import ROUTES  # (method, path_template, requires_auth)

ID_PARAM = re.compile(r"{(\w*_id)}")

def id_routes():
    for method, path, requires_auth in ROUTES:
        if requires_auth and ID_PARAM.search(path):
            yield method, path

@pytest.mark.parametrize("method,path", list(id_routes()))
def test_cross_tenant_denied(client, method, path, tenant_a, tenant_b):
    """tenant_b's token must never succeed against tenant_a's resource ID."""
    resource_id = tenant_a.create_resource_for(path)          # seed as tenant A
    resolved = path.format(**{ID_PARAM.search(path).group(1): resource_id})
    resp = client.request(method, resolved, auth=tenant_b.token)
    assert resp.status_code in (403, 404), f"{method} {resolved} leaked across tenants"
```

Costs: this needs the route table to be introspectable and a way to seed a resource per route generically (a factory registry keyed by resource type — see [fixture-framework-design.md](fixture-framework-design.md)). Routes that can't be auto-seeded (multi-step wizards, resources requiring a specific state machine position) still need a hand-written case — track them explicitly rather than silently excluding them from the generated set, or the exclusion becomes the next finding.

Common failure: sequential integer IDs make guessing trivial but are not the vulnerability — the vulnerability is the missing ownership check. Switching to UUIDs without adding the check is security-by-obscurity and does not close the finding; the test above still passes without it and would still fail if the check is removed.

## Input-Validation Suites

A **test** here is a payload corpus checked into the repo, asserted to be rejected or neutralized at a named layer — not an exploit run against a live target. Keep corpora deterministic and versioned so a new payload class is a diff, not a live download.

| Class | Where to assert | Corpus source | What "pass" means |
|---|---|---|---|
| SQL injection | Query layer / ORM boundary | `sqlmap` payload lists (read-only reference), OWASP WSTG | Parameterized query executes; injected clause has no effect on result set |
| NoSQL injection | Query builder input (Mongo `$where`, operator injection) | Hand-built `{"$ne": null}`-shaped corpus | Operators in user input are rejected or escaped, not interpreted |
| Command injection | Any shell-out (`os.system`, `System.cmd`, backticks) | Shell metacharacter corpus (`; \| & $() \`\``) | Input never reaches a shell; if it must, `execvp`-style arg arrays, not string concatenation |
| Template injection (SSTI) | Any user string rendered through a template engine | `{{7*7}}`, `${7*7}`, engine-specific tags | Renders as literal text, not evaluated |
| LDAP injection | LDAP filter construction | `*)(uid=*))(\|(uid=*` corpus | Filter metacharacters escaped per RFC 4515 |
| XSS — stored | Persisted field rendered back to any viewer | OWASP XSS filter evasion cheat sheet subset | Output-encoded per sink (HTML body vs attribute vs URL vs JS context) |
| XSS — reflected | Any request param echoed into a response | Same corpus, single request/response | Same — encoding matches the sink |
| XSS — DOM | Client-side sink (`innerHTML`, `document.write`, unsanitized router params) | Same corpus, driven through a real browser (Cypress/Playwright) | No sink executes with unescaped user data — assert via a CSP violation report or DOM inspection, not just HTTP status |
| SSRF | Any server-side outbound fetch driven by user input (webhooks, image-by-URL, PDF renderers) | `169.254.169.254`, `localhost`, `file://`, DNS-rebinding hostname, redirect chains | Request to internal/link-local ranges is blocked by an allowlist, not a denylist |
| Path traversal | Any filesystem access keyed by user input | `../`, encoded (`%2e%2e%2f`), null-byte, absolute-path corpus | Resolved path stays under the intended root (`realpath` + prefix check) |
| XXE | Any XML parser fed external input | External entity + parameter entity corpus | Parser configured with external entity resolution disabled — assert via parser config test, not just payload rejection |
| Insecure deserialization | Any `pickle`/`yaml.load`/Java `ObjectInputStream`/PHP `unserialize` on untrusted input | Gadget-chain markers for the language's known-vulnerable deserializer | Untrusted input never reaches the unsafe deserializer at all — assert the safe variant (`yaml.safe_load`, `json`) is what's called |

```javascript
// xss-corpus.test.ts — corpus lives in the repo, not fetched at test time
import corpus from "./fixtures/xss-payloads.json";  // checked in, versioned

test.each(corpus)("comment body neutralizes: %s", async (payload) => {
  const comment = await createComment({ body: payload });
  const rendered = render(comment);              // same render path production uses
  expect(rendered).not.toMatch(/<script/i);
  expect(rendered).not.toContain(payload);        // encoded, not passed through verbatim
});
```

Where in the stack to assert matters more than the payload: assert at the **boundary the control is supposed to live at** (output encoding at render, parameterization at the query layer, allowlist at the SSRF fetch call) rather than only at the HTTP response — a WAF or edge proxy masking an unfixed app-layer bug will pass an HTTP-level test and fail the moment the WAF is bypassed, changed, or the code is reused behind a different edge.

```elixir
# test/security/ssrf_test.exs — allowlist assertion, not a live network call
test "webhook URL rejects link-local and loopback targets" do
  for blocked <- ["http://169.254.169.254/latest/meta-data/",
                  "http://localhost:6379/",
                  "http://127.0.0.1:8500/v1/kv/",
                  "file:///etc/passwd"] do
    assert {:error, :disallowed_host} = MyApp.Webhooks.validate_target(blocked)
  end

  assert {:ok, _} = MyApp.Webhooks.validate_target("https://api.partner.example.com/hook")
end
```

Note the SSRF test asserts against the **resolving function**, not an end-to-end HTTP call — a real outbound request in a unit-level test either hits the network (flaky, slow, and a live SSRF attempt against infrastructure you don't want to actually probe) or requires a stub server, which belongs in an integration-tier test instead. Redirect-chain SSRF (an allowlisted host 302s to a blocked one) needs the integration-tier version with a real or fake HTTP server that issues the redirect, because the vulnerability is specifically that the app followed a redirect without re-validating.

**Mass assignment / over-posting** (API3:2023 territory, adjacent to input validation): a request body containing fields the endpoint's contract never advertises (`{"role": "admin"}` slipped into a self-service profile update) must be silently dropped or explicitly rejected, never bound.

```javascript
test("profile update ignores unexpected role field", async () => {
  const resp = await patchProfile(viewerToken, { name: "New Name", role: "admin" });
  expect(resp.status).toBe(200);
  const reloaded = await getProfile(viewerToken);
  expect(reloaded.role).toBe("viewer");   // unchanged — field was never bound, not silently accepted
});
```

Failure mode: an ORM's default "update all attributes from params" convenience method (Rails' old `update_attributes`, an unguarded Ecto `cast/3` over the full param map instead of an explicit allowlist of permitted fields) is the structural cause; the test above catches the symptom, but the fix is switching to an explicit field allowlist at the changeset/serializer layer.

## Authentication and Session Tests

| Test | Asserts |
|---|---|
| Password policy | Rejects below-minimum length/entropy; accepts high-entropy passphrases (don't over-constrain composition rules past NIST 800-63B guidance) |
| Account lockout / rate limiting | N failed attempts locks or throttles; lockout doesn't itself become a denial-of-service vector against a known username |
| Token expiry | An access token issued at T is rejected after its TTL, using a frozen/injected clock — never a real `sleep(3600)` |
| Token revocation | A revoked/rotated token is rejected on the *next* request, not just refused reissue |
| Session fixation | A session ID issued pre-login is invalidated and replaced post-login — capture the cookie before and after and assert inequality |
| Refresh-token rotation | Using a refresh token invalidates it and issues a new one; replaying the old one is rejected (detects token theft) |
| MFA bypass paths | Every auth entry point (password reset, "remember me", social login, API token issuance) is independently checked for an MFA-skip path — MFA is often enforced on the primary login form and quietly absent from three others |
| Logout invalidates server-side | Post-logout, the prior session/token is rejected server-side — a client-side cookie clear alone does not prove this |

```python
def test_logout_invalidates_session_server_side(client):
    session = client.login(user)
    token = session.token
    client.logout(session)
    # Reuse the token directly against the API, bypassing the client's own cookie jar —
    # proves server-side invalidation, not just that the client forgot the cookie.
    resp = raw_request("/api/me", headers={"Authorization": f"Bearer {token}"})
    assert resp.status_code == 401
```

Failure mode: testing token expiry with real sleeps makes the suite slow and someone eventually shortens the TTL "to make tests faster," silently weakening production. Inject the clock (see [flaky-tests-and-determinism.md](flaky-tests-and-determinism.md) on time as a flake source — the same fix applies here).

```python
def test_expired_access_token_rejected(client, frozen_clock, user):
    token = issue_token(user, ttl_seconds=3600)
    frozen_clock.advance(seconds=3601)          # no real sleep — see flaky-tests-and-determinism.md
    resp = client.get("/api/me", auth=token)
    assert resp.status_code == 401

def test_session_fixation_id_rotates_on_login(client):
    pre_login_session_id = client.get("/").cookies["session_id"]
    client.post("/login", data=valid_credentials)
    post_login_session_id = client.cookies["session_id"]
    assert pre_login_session_id != post_login_session_id
```

The double that belongs here: a **fake** clock (see [test-doubles-and-mocking.md](test-doubles-and-mocking.md)) for token-expiry tests, and a real session store against a **fake** or in-memory backend (not a mock) for session-fixation tests — the fixation bug lives in whether the ID *changes*, which a fake reproduces faithfully, not in the sequence of calls a mock would verify.

## Secrets and Configuration

Tests that fail the build if a production-shaped config has a dev-only setting enabled:

```python
@pytest.mark.parametrize("env_config", load_prod_like_configs())
def test_debug_mode_disabled(env_config):
    assert env_config["DEBUG"] is False

def test_cors_is_not_wildcard_with_credentials(env_config):
    cors = env_config["CORS"]
    assert not (cors["allow_origin"] == "*" and cors["allow_credentials"] is True)

def test_no_default_credentials_in_prod_seed(prod_seed_data):
    assert not any(u.password_hash == DEFAULT_ADMIN_HASH for u in prod_seed_data.users)

def test_error_responses_omit_stack_traces(client, force_500_route):
    resp = client.get(force_500_route)
    assert b"Traceback" not in resp.content
    assert b"at Object." not in resp.content   # Node stack frame marker
```

**Secrets scanning in CI**: run a gitleaks- or trufflehog-class scanner on every push and on full history at least once (`gitleaks detect --source . --log-opts="--all"` or the trufflehog equivalent), and again as a pre-commit hook so a secret never reaches a shared branch in the first place. Treat a scanner hit as a hard CI gate, not a warning — a secret in history is a secret to rotate ([no-key-rotation memory note is about routine rotation policy, not an active leak: an active leak is rotated regardless]). Keep an allowlist file for confirmed false positives (test fixtures that look like keys) checked into the repo and reviewed on change, not an ad hoc per-run suppression.

## SAST / DAST / SCA / IAST

| Category | What it does | Finds | Misses | False-positive burden | Pipeline stage |
|---|---|---|---|---|---|
| **SAST** (Static App Security Testing) | Analyzes source/AST/bytecode without running it (Semgrep, CodeQL, Bandit, `mix sobelow`, ESLint security plugins) | Injection-shaped sinks, hardcoded secrets, unsafe deserialization call sites, known-bad API usage | Business-logic flaws, authz bugs, anything requiring runtime state or cross-service context | **High** — flags syntactically-matching but contextually-safe code; needs a triage/suppress workflow or it gets ignored wholesale | Pre-commit / PR (fast rules), full ruleset nightly |
| **DAST** (Dynamic App Security Testing) | Attacks a running instance externally (OWASP ZAP, Burp Suite active scan) | Real, exploitable runtime behavior — actual XSS reflection, actual auth bypass | Anything behind a flow the scanner's crawler can't reach (multi-step forms, SPA routing, CSRF-token-gated actions) without a scripted auth/nav flow | Moderate — crawler false paths, but a firing finding is usually real | Nightly or per-release, against an ephemeral environment |
| **SCA** (Software Composition Analysis) | Matches dependency versions against known-vulnerability databases (`npm audit`, `mix hex.audit`, `pip-audit`, Grype, Dependabot/Renovate advisories) | Known CVEs in direct and transitive dependencies | Zero-days, vulnerabilities in code you wrote, misuse of a safe library | Low-moderate — mostly real, but severity often overstated for unreachable code paths | Every PR (lockfile diff) + scheduled full rescan (new CVEs against unchanged deps) |
| **IAST** (Interactive App Security Testing) | Instruments the app at runtime during normal test execution, correlating a SAST-style sink with the DAST-style request that actually reached it | Confirmed-reachable vulnerabilities — low false-positive rate by construction | Requires language/runtime agent support; adds overhead; less mature tooling per-language than SAST/DAST | Low — the whole value proposition | Alongside the existing integration/E2E suite, if the language runtime is supported |

Be honest about SAST noise: a fresh SAST rollout on an existing codebase routinely produces hundreds of findings, most low-value. Do not gate merges on full SAST output on day one — triage the initial backlog separately (a security debt ticket, not a CI gate), turn on **new-code-only** gating (fail only on findings introduced in the diff), and expand the gated ruleset deliberately as the backlog burns down. A team that gates on full SAST from day one either stops merging or disables the scanner within a month — both worse than a staged rollout.

## Dependency and Supply-Chain Testing

- **Vulnerability scanning**: SCA tool per stack (above), run on every PR against the lockfile diff.
- **Lockfile integrity**: CI fails if `package-lock.json`/`mix.lock`/`poetry.lock`/`Cargo.lock` doesn't match the manifest (`npm ci` instead of `npm install` in CI is the cheapest version of this check) — prevents an unpinned transitive bump from silently entering a build.
- **SBOM generation**: produce a Software Bill of Materials (CycloneDX or SPDX format, e.g. via `syft` or language-native tooling) as a build artifact on release builds — not a test per se, but a required output that some downstream policy (customer contract, compliance) treats as a gate.
- **License checks**: a license-policy tool (`license-checker`, `pip-licenses`, `mix licenses`) run in CI against an allowlist; see the OSS licensing standing rule for the allowed set (MIT/Apache/BSD-class; anything else needs clean-room treatment) — a new dependency with a disallowed license fails the build the same way a failing test would.
- **Severity-to-action policy** — the practical question every team avoids writing down until an incident forces it:

| Severity | New code (PR gate) | Existing dependency (scheduled scan) |
|---|---|---|
| Critical (network-exploitable, no auth required, RCE-class) | Block merge | File a ticket with a same-day SLA; consider an out-of-band patch |
| High | Block merge | File a ticket with a multi-day SLA |
| Medium | Warn, don't block | Backlog ticket, next planning cycle |
| Low / informational | Log only | Backlog, no SLA |

Write this table down and put it in the CI config's comments — "what blocks a merge" left to reviewer judgment is how a critical CVE sits in a PR queue for two weeks. The one deliberate exception: a **new critical/high finding in a dev-only dependency** (test runner, linter — never reaches production) should not block an unrelated hotfix; route it to the backlog with the same SLA instead of blocking unrelated shipped code.

## Fuzzing as Security Testing

Fuzzing is the highest-yield security technique for parsers, decoders, deserializers, and any code that turns untrusted bytes into structured data — the same code class targeted by injection and deserialization attacks above. Full technique, corpus/dictionary management, and per-stack tooling (libFuzzer, AFL++, atheris, jsfuzz) in [fuzz-testing.md](fuzz-testing.md). The security-specific addition: run fuzz targets under a memory sanitizer (ASan/UBSan for C/C++) so a fuzzer-found crash is triaged as a security bug (memory corruption is exploitable) rather than a mere robustness bug.

## Making Security Tests Non-Flaky and Non-Blocking-in-the-Wrong-Way

- **Deterministic payload corpora, checked into the repo.** Never pull a live payload list from an external cheat-sheet URL at test time — network flake becomes security-test flake, and the corpus silently drifts out of your control. Vendor a snapshot; update it deliberately.
- **DAST against an ephemeral environment**, spun up per-run (a preview deploy, a docker-compose stack, an ArgoCD ApplicationSet preview), never a shared staging environment. Shared staging means a DAST active scan run by one team's pipeline corrupts another team's test data or trips their alerting, and a scan result becomes unreproducible once staging state has moved on.
- **Severity-based gating**, not blanket gating — see the table above. A hard "any SCA finding blocks merge" policy is the single most common reason a team eventually disables their scanner outright under deadline pressure; the fix is to gate on severity from the start, not to remove the gate.
- **Isolate the flake-prone layers**: a DAST crawler timing out on a slow-loading SPA route is a network/timing flake, not evidence of anything security-relevant — apply the same anti-flake discipline (retries at the transport layer only, never at the assertion layer) as any other E2E suite; see [flaky-tests-and-determinism.md](flaky-tests-and-determinism.md) and [ui/network-and-antiflake.md](ui/network-and-antiflake.md).

## Regression Tests for Reported Vulnerabilities

**The single most important process rule in this file**: every security finding — from an internal audit, an external pentest, a bug-bounty submission, or an incident postmortem — gets a permanent regression test before the ticket closes, no exceptions. The test:

1. Reproduces the exact finding (same endpoint, same payload shape, same missing check) against a fixed test fixture — not a live re-run of the pentester's tooling.
2. Is named or commented with the finding's ticket/report ID, so `grep` finds "which test covers CVE-2026-xxxx / pentest-finding-14" instantly.
3. Fails on the vulnerable commit and passes on the fix commit — verify this by checking it out against `git log` before the fix, the same discipline as any bug-fix regression test.
4. Lives in the regular suite, not a separate "security tests" directory that gets skipped when the suite runs slow — a security regression that only runs in a nightly job can silently regress for a day before anyone notices, and if it's excluded from the fast-tier it stops being enforced the way it was meant to be.

A pentest report with 12 findings and 12 tickets that get "fixed" but never get a test is a suite that will fail the same pentest again in eighteen months.

## The Pentest Handoff Boundary

What an internal test suite **can** cover: everything enumerable in advance — the authz matrix, IDOR across every known endpoint, the input-validation corpus, auth/session lifecycle, config hardening, dependency posture. What it **cannot** cover: business-logic abuse chains a human attacker improvises (combining three individually-safe features into an unsafe sequence), social engineering, physical security, and anything requiring adversarial creativity rather than exhaustive enumeration. That gap is exactly what a pentest or bug bounty is for — an internal suite is not a substitute for one, it is what makes the pentest's findings *new* instead of the same 12 things every year.

**What to hand a pentester:**

- Scope document: in-scope hosts/apps, explicitly out-of-scope systems, rules of engagement (rate limits, no-DoS clause, data-handling rules for anything found).
- Test credentials at each role level (least-privilege test accounts, never real customer or production-admin credentials).
- The current authorization matrix (from this file's section above) — so the pentester spends their time on business logic and chained abuse instead of re-discovering your role model from scratch.
- A list of **known-accepted risks** with their rationale (e.g. "self-XSS in an admin-only debug panel, accepted because access requires prior admin compromise") — this prevents a pentest report from re-flagging a risk your organization already evaluated and accepted, and forces that acceptance to be revisited explicitly instead of silently, if the pentester disagrees.

**Converting findings back into tests**: every finding in the final report becomes one regression test (previous section) *and*, where the finding reveals a systemic gap rather than a one-off bug (e.g. "IDOR found on 3 endpoints" reveals the generative IDOR suite didn't cover those routes), a fix to the **generator** — the route-table walk, the authz matrix source — so the same class of gap can't reopen on a fourth endpoint later.

## Per-Stack Notes

**Elixir/Phoenix**: `Plug.CSRFProtection` — test that state-changing requests without a valid CSRF token are rejected (Phoenix's default form helpers attach it; a hand-rolled `fetch` call in a LiveView hook or JS fetch layer is the common place this gets missed). `put_secure_browser_headers` — assert the pipeline sets it and that the resulting response has the expected header set (`x-frame-options`, `x-content-type-options`, a CSP). Ecto parameterization — `Repo.query` with interpolated strings instead of `?`-parameterized fragments is the SQL-injection footgun; a Credo/Sobelow rule plus a targeted injection-corpus test on any raw-SQL escape hatch covers it. `mix sobelow` as the Elixir-specific SAST tool, run in CI.

**JS/TS**: `helmet` (Express) or framework-native header middleware — test the response header set the same way as Phoenix above. CSP testing — assert the `Content-Security-Policy` header exists and, ideally, drive a real browser (Playwright/Cypress) with a CSP-violation listener to catch inline-script regressions the header-string check alone would miss. Prototype pollution — a Node-specific injection class (`{"__proto__": {"polluted": true}}` in JSON body input); test that `Object.prototype` is unaffected after any user-controlled `JSON.parse`-then-merge path, and prefer `Object.create(null)` or a pollution-safe merge (`structuredClone`, a vetted deep-merge library) over ad hoc recursive assignment.

**Python**: Django and Flask specifics — Django's CSRF middleware and `SECURE_*` settings (`SECURE_SSL_REDIRECT`, `SESSION_COOKIE_SECURE`) get the same "assert the production-like config has these on" treatment as the config tests above; Flask has no built-in CSRF protection, so a Flask app needs an explicit test that a CSRF-protection extension (Flask-WTF's or equivalent) is actually wired into every state-changing route, not just present in `requirements.txt`. `bandit` as the Python SAST tool (`bandit -r src/`), tuned to the project's actual risk surface rather than run at default severity everywhere.

**C/C++**: memory-safety is the dominant security-relevant defect class, not injection. Handled via sanitizers (AddressSanitizer, UndefinedBehaviorSanitizer, MemorySanitizer) run against both the unit suite and fuzz targets — a security-relevant memory bug found by ASan under a fuzz corpus is the standard discovery path for this stack. Full coverage in [fuzz-testing.md](fuzz-testing.md) and [stacks/c-cpp-unity.md](stacks/c-cpp-unity.md); this file's contribution is only "treat a sanitizer-caught crash as a security finding, and give it the same permanent-regression-test treatment as any other."
