# JS/TS

Stack-specific idioms for Jest, Vitest, Testing Library, MSW, fast-check, and Stryker in a
JS/TS codebase. Read this after `../test-doubles-and-mocking.md` and `../fixture-management.md`
for the general theory; this file is the "how it actually looks in this language" layer.

## Jest vs Vitest

Both expose near-identical mocking APIs (`vi.fn`/`vi.mock`/`vi.spyOn` mirror `jest.fn`/`jest.mock`/
`jest.spyOn` almost 1:1), so the hoisting/factory/partial-mock guidance below applies to both.
The difference is architectural, not API-level.

| Axis | Jest | Vitest |
|------|------|--------|
| Module system | Own transform pipeline (Babel/ts-jest/swc) + a CommonJS-style module registry it fully controls | Rides Vite's dev server: native ESM, esbuild/SWC transforms, Vite's module graph |
| ESM support | Bolted on (`--experimental-vm-modules`); real ESM mocking is fragile | Native — `vi.mock` hooks the same graph the app uses |
| Speed (cold) | Slower — full transform per file, no shared dev-server cache | Faster — reuses Vite's transform cache |
| Watch mode | Dependency-graph re-run; solid but coarser invalidation | Vite HMR-driven invalidation — near-instant reruns |
| Config | `jest.config.js`; huge preset ecosystem (ts-jest, babel-jest) | `vitest.config.ts`, usually shares `vite.config.ts` |
| Ecosystem | Older, broader (snapshot serializers, custom matchers) | Caught up for unit/component work; thinner for exotic runners |

**Selection:** Vite-based app (most new React/Vue/Svelte) → **Vitest**, one pipeline for dev,
build, and test. Webpack/Next.js/Metro or a large legacy Jest suite → **Jest**; speed it up with
`@swc/jest` rather than migrating working infra. React Native → **Jest** only (Vitest doesn't
support the RN runtime). Samples below use `vi.*`; substitute `jest.*` mechanically.

## Module Mocking Hazards

The largest source of confusing JS test failures — not test logic, but *when* the mock wires up
relative to module loading.

**Hoisting.** `vi.mock()`/`jest.mock()` calls are hoisted above `import` statements by a
babel/swc transform:

```ts
import { getUser } from './userApi';
vi.mock('./userApi'); // actually runs BEFORE the import above, at parse time
```

You cannot rely on control flow you can see in the file — the mock is active before `./userApi`
loads. This is also why a factory can't close over a later local variable.

**Factories can't reference outer-scope variables:**

```ts
// BROKEN — ReferenceError: Cannot access 'mockUser' before initialization
const mockUser = { id: 1, name: 'Ada' };
vi.mock('./userApi', () => ({ getUser: vi.fn(() => mockUser) }));
```

```ts
// FIX — Vitest: vi.hoisted() lifts the value with the mock call
const mockUser = vi.hoisted(() => ({ id: 1, name: 'Ada' }));
vi.mock('./userApi', () => ({ getUser: vi.fn(() => mockUser) }));

// FIX — set behavior after import, in beforeEach, not in the factory (most maintainable)
import { getUser } from './userApi';
vi.mock('./userApi');
beforeEach(() => vi.mocked(getUser).mockReturnValue({ id: 1, name: 'Ada' }));
```

Keep the factory dumb (`vi.fn()` per export) and program behavior per-test.

**ESM live bindings vs CommonJS.** CommonJS `require()` returns a mutable object; ESM exports are
**live bindings** — `import { foo } from './mod'` is a read-only reference, not a copy. Naive
"monkey-patch the import" tricks that worked under CommonJS silently fail under ESM unless the
mock intercepts the whole module graph, which `vi.mock`/`jest.mock` do. Never reassign an
imported binding directly; always mock through the runner's mock API.

**Partial mocks** keep the rest of a module real:

```ts
vi.mock('./userApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./userApi')>()),
  getUser: vi.fn(() => ({ id: 1, name: 'Ada' })), // override just this export
}));
// Jest: ...jest.requireActual('./userApi')
```

Use sparingly — they couple the test to the untouched exports still being correct.

**Mocking a module the SUT already imported.** If a shared setup file imports the real module
first, closures formed during that import keep the real reference — a later `vi.mock` in a test
file only affects *new* resolutions, not ones already bound:

```ts
// setupTests.ts (runs first)
import { db } from './db'; // real instance captured by anything closing over it
// my.test.ts
vi.mock('./db'); // too late for consumers wired up via setupTests
```

Fix: mock at the top of the specific test file (hoisting handles ordering there), never import
the real module in shared setup if any test needs to mock it, or inject the dependency instead
of importing it module-level — this hazard disappears once injection replaces import.

> For the seam-design theory behind why injection beats module mocking, see
> [../test-doubles-and-mocking.md](../test-doubles-and-mocking.md).

## Prefer the Network Seam: MSW Over Module Mocking

Mocking `fetch` or an HTTP client ties the test to *how* the SUT calls out. Mock Service Worker
(MSW) intercepts at the network layer, so it doesn't matter whether the SUT uses `fetch`,
`axios`, or a generated client — all still open a real request MSW answers. If the SUT swaps
`fetch` for `axios` next sprint, a `vi.mock('./httpClient')` test breaks; an MSW handler
asserting on `GET /api/users/:id` keeps passing — the contract under test is the wire request.

```ts
// handlers.ts
import { http, HttpResponse } from 'msw';

export const handlers = [
  http.get('/api/users/:id', ({ params }) => HttpResponse.json({ id: params.id, name: 'Ada' })),
  http.post('/api/users', async ({ request }) => {
    const body = await request.json();
    if (!body.name) return new HttpResponse(null, { status: 422 });
    return HttpResponse.json({ id: '42', ...body }, { status: 201 });
  }),
  http.get('/api/users/:id/orders', () => HttpResponse.error()), // simulate network failure
];
```

```ts
// setupTests.ts — server lifecycle, one server for the run
import { setupServer } from 'msw/node';
import { handlers } from './handlers';

export const server = setupServer(...handlers);
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers()); // per-test overrides don't leak
afterAll(() => server.close());
```

```ts
it('shows an error state when the user fetch fails', async () => {
  server.use(http.get('/api/users/:id', () => new HttpResponse(null, { status: 500 })));
  render(<UserDetail id="1" />);
  expect(await screen.findByText(/couldn't load user/i)).toBeInTheDocument();
});
```

`onUnhandledRequest: 'error'` is not optional — without it an un-handled route falls through to a
real network call (or hangs), producing environment-dependent flake instead of a clear error at
the mistake. Reserve module mocking for non-network collaborators (clock, UUID generator) with no
network seam to intercept.

## Testing Library

**Query priority ladder** — ordered by how closely each mirrors how a user or assistive tech
finds an element:

| Priority | Query | Rationale |
|----------|-------|-----------|
| 1 | `getByRole` (+ accessible name) | What a screen reader announces; catches missing ARIA as a side effect |
| 2 | `getByLabelText` | How a sighted user finds a form field |
| 3 | `getByPlaceholderText` | Weak — placeholders aren't labels, often invisible after focus |
| 4 | `getByText` | Fine for non-interactive content |
| 5 | `getByDisplayValue` | Current form value, useful in edit-flow assertions |
| 6 | `getByAltText` / `getByTitle` | Images and title attributes |
| 7 | `getByTestId` | Escape hatch — nothing else uniquely identifies the element |

Reaching for `getByTestId` first tests implementation (an attribute you invented) instead of the
user's interface.

**`getBy` vs `queryBy` vs `findBy`:** `getBy...` throws if absent (assert present, sync);
`queryBy...` returns `null` (assert absent — `getBy` can't express "not found" without throwing);
`findBy...` returns a Promise that retries until timeout (assert it *will* appear).

```ts
expect(screen.queryByText('Loading...')).not.toBeInTheDocument(); // absence
expect(await screen.findByRole('alert')).toHaveTextContent(/failed/i); // appears later
```

Using `getBy` for async content is a common flake source; a manual poll loop with `queryBy`
reinvents retry logic worse than `findBy`/`waitFor`.

**`userEvent` vs `fireEvent`:** `fireEvent` dispatches one raw event exactly as specified.
`userEvent` simulates the full sequence a real interaction produces (`type()` fires keydown/
keypress/input/keyup per character, updates focus, respects `disabled`) — closer to what the
browser and framework handlers actually observe.

```ts
// FRAGILE — skips focus and per-keystroke events; misses masked-input/debounce bugs
fireEvent.change(input, { target: { value: 'ada@example.com' } });

// CORRECT
const user = userEvent.setup();
await user.click(input);
await user.type(input, 'ada@example.com');
```

Reserve `fireEvent` for events `userEvent` doesn't model (scroll, custom events).

**`waitFor` discipline** — the callback must contain an assertion, not a side effect:

```ts
// WRONG — re-clicks on every poll
await waitFor(() => { fireEvent.click(button); });

// RIGHT — action once, then poll for its effect
fireEvent.click(button);
await waitFor(() => expect(mockSubmit).toHaveBeenCalledTimes(1));
```

**Anti-pattern:** asserting on class names, instance state, or internal props — Fragile Test
(Interface Sensitivity, see `../test-smells-and-refactorings.md`):

```ts
// BAD — coupled to a CSS Module hash
expect(wrapper.find('.Modal_isOpen__3xJ2').exists()).toBe(true);
// GOOD — the user-visible contract
expect(screen.getByRole('dialog', { name: /confirm delete/i })).toBeVisible();
```

## Async Testing

**`act()` warnings** mean a state update happened outside the tracking Testing Library's queries
rely on for synchronization — a signal to await the right thing, not to suppress:

| Cause | Fix |
|-------|-----|
| Unawaited async state update | `await user.click(...)`, or `await findBy...` for settled state |
| Timer-driven update, no fake timers | Fake timers + explicit flush (below) |
| Fire-and-forget effect fetch | `await screen.findByText(...)` instead of asserting immediately |

**Fake timers**, with microtask flush:

```ts
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('shows the toast, then hides it', async () => {
  render(<Toast message="Saved" delayMs={2000} hideAfterMs={3000} />);
  expect(screen.queryByText('Saved')).not.toBeInTheDocument();
  await vi.advanceTimersByTimeAsync(2000); // fires the timer AND flushes microtasks
  expect(screen.getByText('Saved')).toBeInTheDocument();
  await vi.advanceTimersByTimeAsync(3000);
  expect(screen.queryByText('Saved')).not.toBeInTheDocument();
});
```

`advanceTimersByTime` alone advances the clock but doesn't flush a `.then()` chain queued by the
timer callback — use the `*Async` variant (Vitest) or follow `jest.advanceTimersByTime` with
`await Promise.resolve()` (Jest).

**Debounce, deterministically** — assert the exact boundary, not just "eventually called":

```ts
it('calls search once after typing stops', async () => {
  vi.useFakeTimers();
  const user = userEvent.setup({ delay: null }); // don't let userEvent fight fake timers
  render(<SearchBox onSearch={mockSearch} debounceMs={300} />);
  await user.type(screen.getByRole('searchbox'), 'ada');
  vi.advanceTimersByTime(299);
  expect(mockSearch).not.toHaveBeenCalled(); // proves the window is real
  vi.advanceTimersByTime(1);
  expect(mockSearch).toHaveBeenCalledExactlyOnceWith('ada');
});
```

**Unhandled-rejection failures that silently pass** — an un-awaited promise's rejection is
orphaned, not attributed to the test:

```ts
// SILENTLY PASSES even if fetchUser rejects — missing return/await
it('loads the user', () => {
  fetchUser('1').then((user) => expect(user.name).toBe('Ada'));
});
// FIX
it('loads the user', async () => {
  expect((await fetchUser('1')).name).toBe('Ada');
});
```

Enable `no-floating-promises` (`@typescript-eslint`) or `jest/valid-expect-in-promise` so this
fails CI, not review.

## TypeScript-Specific

**Typing mocks:**

```ts
vi.mock('./userApi');
const mockedApi = vi.mocked(UserApi, { deep: true }); // keeps signatures, adds mock methods
mockedApi.getUser.mockResolvedValue({ id: '1', name: 'Ada' }); // return type still checked
// Jest: const mockedApi = UserApi as jest.Mocked<typeof UserApi>;
```

**`as any` erodes the point of typing a mock:**

```ts
// A typo here is never caught — the return-type contract is silenced
(getUser as any).mockResolvedValue({ nam: 'Ada' });
```

This is the type-level equivalent of Mystery Guest: the real dependency (the type contract) is
invisible. Prefer `vi.mocked()`/`jest.Mocked<T>`; if a cast is unavoidable, narrow it
(`as Pick<UserApi, 'getUser'>`) rather than reach for `any`.

**Type-level tests** for library authors — runtime tests can't catch a regression in the *type*
surface. Use `expectTypeOf` (Vitest, built in) or `tsd` (works with Jest):

```ts
test('pick narrows the return type', () => {
  const result = pick({ id: 1, name: 'Ada', email: 'a@x.com' }, ['id', 'name']);
  expectTypeOf(result).toEqualTypeOf<{ id: number; name: string }>();
});
```

Zero runtime assertions — fails at `tsc` time if the generic's inference degrades.

**Testing generics:** exercise more than one concrete type parameter — a generic only ever
called with `string` can silently break for `number` or a union:

```ts
describe.each([['string', 'a', 'b'], ['number', 1, 2]] as const)('dedupe<%s>', (_l, a, b) => {
  it('preserves type while removing duplicates', () => {
    expect(dedupe([a, a, b])).toEqual([a, b]);
  });
});
```

## Snapshot Testing

Useful in a narrow band: output that is **serializable, small, and actually reviewed** — a
formatted string, a normalized API shape, CLI help text. Failure mode: a large snapshot (full
rendered HTML) gets rubber-stamped with `-u` the moment CI turns red, because no reviewer reads a
4,000-line diff — at that point it asserts nothing, just mirrors current behavior.

```ts
// GOOD — small, semantic, a human will read this diff
expect(formatCurrency(1234.5, 'USD')).toMatchInlineSnapshot(`"$1,234.50"`);
// RISKY — unbounded growth, one unrelated className change forces a blind -u
expect(container).toMatchSnapshot();
```

Inline snapshots put the expected value directly in the test file's diff instead of a separate
`.snap` file most PR tools collapse. The rule: **a snapshot is only as good as its review** — an
unread `-u` converts the test into "record whatever happens," Assertion Roulette's sibling.

## Fixtures and Factories

Prefer a typed factory over ad hoc literals scattered across specs — one place a new domain
field has to be handled.

```ts
import { faker } from '@faker-js/faker';
import { Factory } from 'fishery';
import type { User } from '../types';

faker.seed(20260905); // deterministic runs, reproducible failures

export const userFactory = Factory.define<User>(({ sequence }) => ({
  id: `user-${sequence}`, // uniqueness without cross-test coordination
  name: faker.person.fullName(),
  email: faker.internet.email(),
  role: 'member',
}));

const admin = userFactory.build({ role: 'admin' }); // override only what the test cares about
```

A plain typed builder function is a fine substitute without the fishery dependency — the
property that matters is one function, typed against the domain type, every test calls instead
of hand-written literals. Never skip `faker.seed(...)` in a suite that asserts on generated
values — unseeded runs make failures unreproducible between local and CI.

## Property-Based Testing (fast-check)

```ts
import fc from 'fast-check';

test('clamp output is always within [min, max]', () => {
  fc.assert(fc.property(fc.integer(), fc.integer(), fc.integer(), (value, a, b) => {
    const [min, max] = a <= b ? [a, b] : [b, a];
    const result = clamp(value, min, max);
    return result >= min && result <= max; // the invariant, not a fixed expected value
  }));
});
```

On failure, fast-check **shrinks** the counterexample to the smallest input that still fails —
far more useful in a bug report than the original random triple; `fc.assert` reruns and reports
the shrunk case automatically.

> For generator design, stateful properties, and metamorphic testing, see
> [../property-based-testing.md](../property-based-testing.md).

## Mutation Testing (Stryker)

```json
{
  "packageManager": "npm",
  "testRunner": "vitest",
  "mutate": ["src/**/*.ts", "!src/**/*.test.ts"],
  "incremental": true,
  "incrementalFile": ".stryker-tmp/incremental.json",
  "thresholds": { "high": 80, "low": 60, "break": 55 }
}
```

`incremental: true` reuses prior per-mutant results for unchanged files — the difference between
viable and not on anything beyond a small package. Set `thresholds.break` at or slightly under
the current score so it ratchets rather than aspires. Realistic runtime: the suite runs once per
surviving mutant candidate (test-impact filtered) — budget 10-50x plain suite runtime for a full
run; hence incremental mode plus diff-scoped mutation on PRs, full runs nightly.

> For mutation operators, equivalent mutants, and score interpretation, see
> [../defect-seeding-and-mutation-testing.md](../defect-seeding-and-mutation-testing.md).

## Coverage: c8/V8 vs Istanbul

| | c8 / V8 native | Istanbul |
|---|---|---|
| Mechanism | Reads V8's built-in execution counters | Instruments source with injected counter statements |
| Speed | Fast, near-zero overhead | Slower — every file rewritten first |
| Why they disagree | Maps to source via source maps; poor maps on minified/transpiled code merge or misattribute branches | Instruments the original AST — exact branch attribution regardless of source maps |
| Default in | Vitest (`@vitest/coverage-v8`) | Jest (`babel-plugin-istanbul`); Vitest offers `@vitest/coverage-istanbul` as a swap-in |

Per-file thresholds catch what a global threshold misses — one well-tested giant file dragging
the average up while a new untested file ships underneath it:

```json
{ "coverage": { "provider": "v8", "thresholds": { "lines": 80, "perFile": true, "100": ["src/billing/**"] } } }
```

> For what coverage numbers can and cannot prove, see
> [../coverage-and-adequacy.md](../coverage-and-adequacy.md).

## Component vs E2E

A component test (Testing Library, or Cypress/Playwright component testing) renders in isolation
with mocked/MSW-stubbed dependencies — fast, runs every push, pinpoints one component. E2E drives
the real built app through a real browser against a real backend — slower, environment-sensitive,
answers "does the integrated system work," not "does this component render given these props."
Put branching logic and accessibility assertions in component tests; reserve E2E for the handful
of critical journeys (checkout, auth, primary create flow).

> For the three-layer UI architecture and the full decision, see
> [../ui/index.md](../ui/index.md).

## Node-Specific Concerns

**Streams:**

```ts
import { Readable } from 'node:stream';
import { finished } from 'node:stream/promises';

it('uppercases each chunk', async () => {
  const chunks: string[] = [];
  const upper = Readable.from(['a', 'b', 'c']).pipe(new UppercaseTransform());
  upper.on('data', (c) => chunks.push(c.toString()));
  await finished(upper);
  expect(chunks).toEqual(['A', 'B', 'C']);
});
```

**CLI entry points** — separate parsing/business logic from the `process.exit`/`process.argv`
shell so logic is testable without spawning a subprocess; cover the thin shell with one or two
real-process integration tests (`execa`/`execFile`), not full coverage.

**`--runInBand`** forces serial execution. A test that fails only under full parallelism but
passes alone signals shared external state (a port, a temp path, a shared DB) rather than a test
bug — use it (or Vitest's single-fork pool) to confirm the diagnosis before hunting the resource.

**Worker-thread/child-process tests:** mock `worker_threads`/`child_process` at the boundary for
unit tests of orchestration logic; keep a few real-process integration tests for the actual
worker script.

**Temp-directory hygiene:** unique dir per test (`fs.mkdtemp`), removed in `afterEach`/`finally` —
a hardcoded path is Shared Fixture (Mutable) across parallel workers and produces Test Run War
failures visible only in CI's parallel runner.

## Common JS Test Smells

- **Testing the framework** — asserting `useState` updates state, not what your component does.
- **Over-mocking** — mock setup longer than the assertions means the seam is wrong; mock the
  network boundary via MSW instead of every internal module.
- **`waitFor` wrapping an assertion that never retries** — a captured constant compared to
  itself; passes instantly regardless of whether the real condition is ever true.
- **Un-awaited async assertions** — the rejection/assertion inside a promise never reaches the
  runner; suite reports green.
- **Shared-module-state leak between test files** — a module-level mutable cache surviving worker
  reuse; reset with `resetModules` or remove import-time mutability.

## Symptom → Cause → Fix

| Symptom | Likely cause | Fix |
|---|---|---|
| `Cannot access 'x' before initialization` in a mock factory | Factory closes over a variable declared after the hoisted mock | `vi.hoisted()`, inline the literal, or set behavior in `beforeEach` after import |
| Mock has no effect; real implementation still runs | Module already imported/cached by shared setup before the mock | Mock at the top of the specific test file; don't import the real module in shared setup |
| Passes locally, fails in CI only | Shared temp path/port across workers, or unseeded random data | Unique temp dirs; `faker.seed()`; `--runInBand` to confirm |
| `act()` warning but test "passes" | State update after the test's sync point | `await user.*`/`findBy*` instead of asserting immediately |
| Debounce test flaky, or asserts nothing about timing | Real timers racing the test | Fake timers + assert at `delay-1` and `delay` |
| "Unable to find element" for async content | `getBy` used before content exists | `findBy*`/`waitFor` |
| Snapshot diff huge, rubber-stamped with `-u` | Full-tree/response snapshot | Narrow serializable snapshot; inline for human review |
| Typo in a mocked field goes uncaught | `as any` on the mock | `vi.mocked()`/`jest.Mocked<T>` |
| Fails only alongside other tests in the same file/process | Shared mutable module-level state | Reset module state per test; avoid import-time mutability |
| Mutation run takes hours in CI | Full non-incremental run every push | `incremental: true`, diff-scoped on PRs, full nightly |

> For test-double taxonomy and don't-mock-what-you-don't-own, see
> [../test-doubles-and-mocking.md](../test-doubles-and-mocking.md).
> For generator/shrinking theory, see [../property-based-testing.md](../property-based-testing.md).
> For mutation operators and score interpretation, see
> [../defect-seeding-and-mutation-testing.md](../defect-seeding-and-mutation-testing.md).
> For web UI architecture, see [../ui/index.md](../ui/index.md).
> For authoring a fixture framework, see [../fixture-framework-design.md](../fixture-framework-design.md).
