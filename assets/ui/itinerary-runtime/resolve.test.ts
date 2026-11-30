/**
 * itinerary-runtime — the planner's own tests.
 *
 * resolve.ts is Cypress-free precisely so this file can exist. The mode lattice
 * and the subject floor are the parts most likely to be gotten wrong, and a suite
 * that asks teams to prove their tests catch bugs should prove its own do.
 *
 * Written for Vitest; `describe/it/expect` are compatible with Jest as-is.
 */

import { describe, expect, it } from 'vitest';
import { createGraph, edge, state, validateGraph, type Graph } from './graph';
import { isAtOrAfter, planRoute, resolveMode, resolvePath, resolvePlan, subjectMembership } from './resolve';
import type { Mode } from './types';

const noop = () => undefined;

function fixture(): Graph {
  const g = createGraph();
  state('anon', { assert: noop }, g);
  state('authed', { assert: noop }, g);
  state('cart.filled', { assert: noop }, g);
  state('checkout.payment', { assert: noop }, g);
  state('order.placed', { assert: noop }, g);

  edge('anon', 'authed', { name: 'auth', ui: noop, fast: noop, cost: { fast: 300, ui: 12_000 } }, g);
  edge('authed', 'cart.filled', { name: 'fill-cart', ui: noop, fast: noop, cost: { fast: 250, ui: 9_000 } }, g);
  edge('cart.filled', 'checkout.payment', { name: 'begin-checkout', ui: noop, fast: noop }, g);
  edge('checkout.payment', 'order.placed', { name: 'pay', ui: noop, fast: noop }, g);
  return g;
}

const modes = (g: Graph, opts: Parameters<typeof resolvePlan>[3] = {}) =>
  resolvePlan(g, 'anon', 'order.placed', opts).edges.map((r) => [r.edge.name, r.mode] as [string, Mode]);

describe('the subject floor', () => {
  it('forces ui on every edge inside the subject interval', () => {
    const g = fixture();
    expect(modes(g, { subject: { from: 'checkout.payment' } })).toEqual([
      ['auth', 'fast'],
      ['fill-cart', 'fast'],
      ['begin-checkout', 'fast'],
      ['pay', 'ui'],
    ]);
  });

  it('cannot be lowered by any override', () => {
    const g = fixture();
    const resolved = modes(g, {
      subject: { from: 'checkout.payment' },
      overrides: { callSite: { pay: 'fast' }, edgeTags: { pay: 'fast' }, scenario: 'fast', env: 'fast' },
    });
    expect(resolved.find(([name]) => name === 'pay')).toEqual(['pay', 'ui']);
  });

  it('honours an interval that ends before the terminal state', () => {
    const g = fixture();
    expect(modes(g, { subject: { from: 'cart.filled', to: 'checkout.payment' } })).toEqual([
      ['auth', 'fast'],
      ['fill-cart', 'fast'],
      ['begin-checkout', 'ui'],
      ['pay', 'fast'],
    ]);
  });

  it('rejects a subject that is not on the route', () => {
    const g = fixture();
    expect(() => modes(g, { subject: { from: 'nowhere' } })).toThrow(/not on the route/);
  });
});

describe('precedence', () => {
  const cases: Array<{ name: string; overrides: Parameters<typeof resolveMode>[2]; expected: [Mode, string] }> = [
    { name: 'nothing said', overrides: {}, expected: ['fast', 'default'] },
    { name: 'env only', overrides: { env: 'ui' }, expected: ['ui', 'env-default'] },
    { name: 'feature beats env', overrides: { env: 'ui', feature: 'fast' }, expected: ['fast', 'feature-tag'] },
    { name: 'scenario beats feature', overrides: { feature: 'fast', scenario: 'ui' }, expected: ['ui', 'scenario-tag'] },
    { name: 'edge tag beats scenario', overrides: { scenario: 'fast', edgeTags: { auth: 'ui' } }, expected: ['ui', 'edge-tag'] },
    { name: 'call site beats all', overrides: { edgeTags: { auth: 'ui' }, callSite: { auth: 'fast' } }, expected: ['fast', 'call-site'] },
  ];

  for (const { name, overrides, expected } of cases) {
    it(name, () => {
      const g = fixture();
      const { mode, reason } = resolveMode(g.byName.get('auth')!, false, overrides);
      expect([mode, reason]).toEqual(expected);
    });
  }
});

describe('capability trumps preference', () => {
  it('walks the ui when an edge declares no fast()', () => {
    const g = createGraph();
    state('a', { assert: noop }, g);
    state('b', { assert: noop }, g);
    edge('a', 'b', { name: 'only-ui', ui: noop }, g);
    const { mode, reason } = resolveMode(g.byName.get('only-ui')!, false, {});
    expect([mode, reason]).toEqual(['ui', 'no-fast-impl']);
  });

  it('reports irreducible edges instead of pretending full mode ran', () => {
    const g = createGraph();
    state('a', { assert: noop }, g);
    state('b', { assert: noop }, g);
    edge('a', 'b', { name: 'aged-account', fast: noop }, g);
    const plan = resolvePlan(g, 'a', 'b', { overrides: { env: 'ui' } });
    expect(plan.edges[0].mode).toBe('fast');
    expect(plan.edges[0].reason).toBe('irreducible');
    expect(plan.irreducible.map((e) => e.name)).toEqual(['aged-account']);
  });

  it('refuses an irreducible edge inside the subject', () => {
    const g = createGraph();
    state('a', { assert: noop }, g);
    state('b', { assert: noop }, g);
    edge('a', 'b', { name: 'aged-account', fast: noop }, g);
    expect(() => resolvePlan(g, 'a', 'b', { subject: { from: 'a' } })).toThrow(/declares no ui\(\)/);
  });
});

describe('routing', () => {
  it('is deterministic and prefers the cheaper interchangeable route', () => {
    const g = createGraph();
    state('a', { assert: noop }, g);
    state('slow', { assert: noop }, g);
    state('quick', { assert: noop }, g);
    state('z', { assert: noop }, g);
    edge('a', 'slow', { name: 'a-slow', fast: noop, cost: { fast: 900 } }, g);
    edge('slow', 'z', { name: 'slow-z', fast: noop, cost: { fast: 900 } }, g);
    edge('a', 'quick', { name: 'a-quick', fast: noop, cost: { fast: 10 } }, g);
    edge('quick', 'z', { name: 'quick-z', fast: noop, cost: { fast: 10 } }, g);

    expect(planRoute(g, 'a', 'z').map((e) => e.name)).toEqual(['a-quick', 'quick-z']);
    expect(planRoute(g, 'a', 'z').map((e) => e.name)).toEqual(['a-quick', 'quick-z']);
  });

  it('never lets prologue route choice change a resolved subject mode', () => {
    // The guarantee that makes "search the prologue" safe: whichever way the
    // planner gets there, what the test proves is unchanged.
    const g = fixture();
    const cheap = modes(g, { subject: { from: 'checkout.payment' } });
    g.byName.get('auth')!.cost = { fast: 99_999 };
    const expensive = modes(g, { subject: { from: 'checkout.payment' } });
    expect(expensive.find(([n]) => n === 'pay')).toEqual(cheap.find(([n]) => n === 'pay'));
  });

  it('errors on an unroutable target rather than silently doing nothing', () => {
    const g = fixture();
    state('island', { assert: noop }, g);
    expect(() => planRoute(g, 'anon', 'island')).toThrow(/no route/);
  });
});

describe('subjectMembership', () => {
  it('marks no edges when no subject is declared', () => {
    const g = fixture();
    const path = planRoute(g, 'anon', 'order.placed');
    expect(subjectMembership(path, undefined)).toEqual([false, false, false, false]);
  });
});

describe('multi-leg routes (.through)', () => {
  it('evaluates a subject interval that spans two legs', () => {
    // Regression: resolving each leg separately threw "not on the route" on the leg
    // that did not contain the subject start.
    const g = fixture();
    const path = [
      ...planRoute(g, 'anon', 'cart.filled'),
      ...planRoute(g, 'cart.filled', 'order.placed'),
    ];
    const plan = resolvePath(path, 'anon', 'order.placed', {
      subject: { from: 'cart.filled', to: 'order.placed' },
    });
    expect(plan.edges.map((r) => [r.edge.name, r.mode])).toEqual([
      ['auth', 'fast'],
      ['fill-cart', 'fast'],
      ['begin-checkout', 'ui'],
      ['pay', 'ui'],
    ]);
  });
});

describe('isAtOrAfter', () => {
  it('is true for the origin itself and anything downstream of it', () => {
    const g = fixture();
    expect(isAtOrAfter(g, 'cart.filled', 'cart.filled')).toBe(true);
    expect(isAtOrAfter(g, 'cart.filled', 'order.placed')).toBe(true);
  });

  it('is false for states that lie before the origin', () => {
    // This is what makes the when-in-prologue lint correct for MULTI-HOP subjects;
    // the previous `from === subjectStart` stub reported every one of them as prologue.
    const g = fixture();
    expect(isAtOrAfter(g, 'cart.filled', 'anon')).toBe(false);
    expect(isAtOrAfter(g, 'cart.filled', 'authed')).toBe(false);
  });
});

describe('validateGraph', () => {
  it('does not demand an invariant on an origin state nothing arrives at', () => {
    const g = createGraph();
    state('anon', {}, g); // no assert: nothing ever arrives here
    state('authed', { assert: noop }, g);
    edge('anon', 'authed', { name: 'auth', ui: noop, fast: noop }, g);
    expect(() => validateGraph(g)).not.toThrow();
  });

  it('demands an invariant on every state a hop can land in', () => {
    const g = createGraph();
    state('anon', {}, g);
    state('authed', {}, g); // arrivable, no assert
    edge('anon', 'authed', { name: 'auth', ui: noop, fast: noop }, g);
    expect(() => validateGraph(g)).toThrow(/can be arrived at but declares no assert/);
  });
});
