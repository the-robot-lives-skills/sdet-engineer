/**
 * itinerary-runtime — the pure planner.
 *
 * NOTHING in this file imports Cypress. Route selection and mode resolution are
 * the parts most likely to be gotten wrong, so they are pure functions with a
 * table-driven test (resolve.test.ts). The skill should practice what it preaches.
 *
 * Two rules govern everything here:
 *
 *   1. SEARCH THE PROLOGUE, DECLARE THE SUBJECT. Hops before the subject are
 *      fixture setup; their implementation is interchangeable so long as the end
 *      state is correct, and the arrival invariant is what proves that. Hops
 *      inside the subject ARE the system under test, so the path through them is
 *      declared, never searched.
 *
 *   2. THE FLOOR CANNOT BE LOWERED. Every edge in the subject interval runs ui.
 *      Overrides only ever raise. This is why every override is safe by
 *      construction and needs no further guarding.
 */

import type { EdgeName, EdgeSpec, Mode, ModeReason, StateName } from './types';
import { MODE_RANK, isIrreducible } from './types';
import { GraphError, type Graph } from './graph';

export interface ModeOverrides {
  /** .forceUi()/.forceFast(), or a {mode} phrase in a Gherkin step. */
  callSite?: Partial<Record<EdgeName, Mode>>;
  /** @ui:<edge> / @fast:<edge> */
  edgeTags?: Partial<Record<EdgeName, Mode>>;
  /** @mode:full / @mode:fast on the Scenario. */
  scenario?: Mode;
  /** The same tags inherited from the Feature or Rule. */
  feature?: Mode;
  /** ITINERARY_MODE. */
  env?: Mode;
}

/** An interval of the route that must be walked for real. Omit it entirely when
 *  the spec body performs the subject — then the whole itinerary is prologue,
 *  which is the common case. */
export interface Subject {
  from: StateName;
  /** Defaults to the terminal state. */
  to?: StateName;
}

export interface ResolvedEdge {
  edge: EdgeSpec;
  mode: Mode;
  reason: ModeReason;
  inSubject: boolean;
}

export interface Plan {
  from: StateName;
  to: StateName;
  edges: ResolvedEdge[];
  /** Edges the run could not walk for real. Full mode must report these, or it
   *  silently is not full. */
  irreducible: EdgeSpec[];
}

/* ------------------------------------------------------------------ routing */

/**
 * Shortest route by advisory cost, with hop count and then declaration order as
 * tiebreaks. Deterministic: the same graph always yields the same route.
 *
 * Planning uses a single planningMode (the run default) for weights. That is what
 * makes this non-circular — the run default is known before anything is resolved,
 * so route choice never depends on a per-edge mode that depends on the route.
 */
export function planRoute(
  graph: Graph,
  from: StateName,
  to: StateName,
  planningMode: Mode = 'fast',
): EdgeSpec[] {
  if (!graph.states.has(from)) throw new GraphError(`unknown origin state "${from}"`);
  if (!graph.states.has(to)) throw new GraphError(`unknown target state "${to}"`);
  if (from === to) return [];

  const weight = (e: EdgeSpec): number => e.cost?.[planningMode] ?? 1;

  const dist = new Map<StateName, number>([[from, 0]]);
  const hops = new Map<StateName, number>([[from, 0]]);
  const prev = new Map<StateName, EdgeSpec>();
  const settled = new Set<StateName>();

  for (;;) {
    let current: StateName | undefined;
    let best = Infinity;
    let bestHops = Infinity;
    for (const [node, d] of dist) {
      if (settled.has(node)) continue;
      const h = hops.get(node) ?? Infinity;
      if (d < best || (d === best && h < bestHops)) {
        current = node;
        best = d;
        bestHops = h;
      }
    }
    if (current === undefined) break;
    if (current === to) break;
    settled.add(current);

    for (const e of graph.adjacency.get(current) ?? []) {
      const nextDist = best + weight(e);
      const nextHops = bestHops + 1;
      const knownDist = dist.get(e.to) ?? Infinity;
      const knownHops = hops.get(e.to) ?? Infinity;
      // Strict improvement only, so ties fall to whichever edge was declared first.
      if (nextDist < knownDist || (nextDist === knownDist && nextHops < knownHops)) {
        dist.set(e.to, nextDist);
        hops.set(e.to, nextHops);
        prev.set(e.to, e);
      }
    }
  }

  if (!prev.has(to)) {
    throw new GraphError(`no route from "${from}" to "${to}"`);
  }

  const path: EdgeSpec[] = [];
  let cursor: StateName = to;
  while (cursor !== from) {
    const e = prev.get(cursor);
    if (!e) throw new GraphError(`broken route reconstructing "${from}" -> "${to}"`);
    path.unshift(e);
    cursor = e.from;
  }
  return path;
}

/* ------------------------------------------------------- subject membership */

/**
 * Which edges of the route fall inside the subject interval.
 *
 * Subject bounds are STATE names. `{ from: 'checkout.payment' }` means every edge
 * from that state onward. An edge is inside when its whole span lies within the
 * interval.
 */
export function subjectMembership(path: EdgeSpec[], subject?: Subject): boolean[] {
  if (!subject || path.length === 0) return path.map(() => false);

  const states: StateName[] = [path[0].from, ...path.map((e) => e.to)];
  const start = states.indexOf(subject.from);
  if (start === -1) {
    throw new GraphError(
      `subject state "${subject.from}" is not on the route (${states.join(' -> ')}). ` +
        `Name a state the itinerary actually passes through, or drop .subject() if the ` +
        `spec body performs the subject.`,
    );
  }
  const endName = subject.to ?? states[states.length - 1];
  const end = states.indexOf(endName, start);
  if (end === -1) {
    throw new GraphError(
      `subject end state "${endName}" does not follow "${subject.from}" on the route (${states.join(' -> ')})`,
    );
  }
  return path.map((_, i) => i >= start && i + 1 <= end);
}

/* ------------------------------------------------------- mode resolution */

/**
 * The lattice. Precedence high -> low, with the subject floor above all of it.
 *
 * Note what is NOT here: no consultation of page state. Mode resolves statically,
 * before anything is enqueued. An edge whose availability depends on what is
 * currently rendered is conditional testing wearing a graph costume, and is banned
 * (network-and-antiflake.md).
 */
export function resolveMode(
  edge: EdgeSpec,
  inSubject: boolean,
  overrides: ModeOverrides = {},
): { mode: Mode; reason: ModeReason } {
  if (inSubject) {
    if (isIrreducible(edge)) {
      throw new GraphError(
        `edge "${edge.name}" is inside the subject but declares no ui(). The subject ` +
          `cannot be fast-forwarded — either give the edge a ui() implementation or ` +
          `narrow .subject().`,
      );
    }
    // forceUi on a subject edge is a no-op, not an error: the floor already holds.
    return { mode: 'ui', reason: 'subject-floor' };
  }

  const chain: Array<[Mode | undefined, ModeReason]> = [
    [overrides.callSite?.[edge.name], 'call-site'],
    [overrides.edgeTags?.[edge.name], 'edge-tag'],
    [overrides.scenario, 'scenario-tag'],
    [overrides.feature, 'feature-tag'],
    [overrides.env, 'env-default'],
  ];

  let picked: Mode = 'fast';
  let reason: ModeReason = 'default';
  for (const [mode, why] of chain) {
    if (mode) {
      picked = mode;
      reason = why;
      break;
    }
  }

  // Capability trumps preference in both directions.
  if (picked === 'fast' && !edge.fast) return { mode: 'ui', reason: 'no-fast-impl' };
  if (picked === 'ui' && isIrreducible(edge)) return { mode: 'fast', reason: 'irreducible' };
  return { mode: picked, reason };
}

/**
 * Resolve modes over an ALREADY-PLANNED path.
 *
 * Split out from resolvePlan so a multi-leg itinerary (.through(...)) can plan each
 * leg separately, concatenate, and then compute subject membership ONCE against the
 * combined route — otherwise a subject interval spanning two legs would be evaluated
 * per leg and throw "not on the route" on the leg that does not contain its start.
 */
export function resolvePath(
  path: EdgeSpec[],
  from: StateName,
  to: StateName,
  options: { subject?: Subject; overrides?: ModeOverrides } = {},
): Plan {
  const overrides = options.overrides ?? {};
  const membership = subjectMembership(path, options.subject);

  const edges: ResolvedEdge[] = path.map((edge, i) => {
    const inSubject = membership[i];
    const { mode, reason } = resolveMode(edge, inSubject, overrides);
    return { edge, mode, reason, inSubject };
  });

  return {
    from,
    to,
    edges,
    irreducible: edges.filter((r) => r.reason === 'irreducible').map((r) => r.edge),
  };
}

export function resolvePlan(
  graph: Graph,
  from: StateName,
  to: StateName,
  options: { subject?: Subject; overrides?: ModeOverrides } = {},
): Plan {
  const path = planRoute(graph, from, to, options.overrides?.env ?? 'fast');
  return resolvePath(path, from, to, options);
}

/**
 * Is `state` at or after `origin` in the graph? Used by the Gherkin lint, which has
 * a subject START state but no resolved route to measure against. Reachability is
 * the graph-only answer: if the subject's origin can reach this state, the state
 * does not lie before the subject.
 */
export function isAtOrAfter(graph: Graph, origin: StateName, state: StateName): boolean {
  if (origin === state) return true;
  const seen = new Set<StateName>([origin]);
  const queue: StateName[] = [origin];
  while (queue.length) {
    const current = queue.shift() as StateName;
    for (const e of graph.adjacency.get(current) ?? []) {
      if (e.to === state) return true;
      if (!seen.has(e.to)) {
        seen.add(e.to);
        queue.push(e.to);
      }
    }
  }
  return false;
}

/** One-line route summary for the spec log. */
export function describePlan(plan: Plan): string {
  if (plan.edges.length === 0) return `${plan.from} (already there)`;
  const hops = plan.edges
    .map((r) => `${r.edge.name}[${r.mode}${r.inSubject ? '*' : ''}]`)
    .join(' -> ');
  return `${plan.from} -> ${plan.to}: ${hops}`;
}

/** Highest mode wins — exported so callers can merge overrides without lowering. */
export function raise(a: Mode, b: Mode): Mode {
  return MODE_RANK[a] >= MODE_RANK[b] ? a : b;
}
