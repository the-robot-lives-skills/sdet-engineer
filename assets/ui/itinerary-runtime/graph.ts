/**
 * itinerary-runtime — the state graph registry.
 *
 * Declaration is data. Nothing here imports Cypress, touches the DOM, or enqueues
 * a command; edge implementations are stored as functions and only invoked by
 * run.ts. Validation is eager so a typo in a state name fails at load time rather
 * than as an unroutable itinerary halfway through a suite.
 */

import type { EdgeName, EdgeSpec, StateName, StateSpec } from './types';

export class GraphError extends Error {
  constructor(message: string) {
    super(`[itinerary] ${message}`);
    this.name = 'GraphError';
  }
}

export interface Graph {
  states: Map<StateName, StateSpec>;
  edges: EdgeSpec[];
  /** from-state -> outgoing edges, in declaration order (keeps routing deterministic). */
  adjacency: Map<StateName, EdgeSpec[]>;
  byName: Map<EdgeName, EdgeSpec>;
}

export function createGraph(): Graph {
  return { states: new Map(), edges: [], adjacency: new Map(), byName: new Map() };
}

/** The module-level graph most suites use. Tests of the runtime build their own. */
export const defaultGraph: Graph = createGraph();

export function state(
  name: StateName,
  spec: Omit<StateSpec, 'name'> = {},
  graph: Graph = defaultGraph,
): StateSpec {
  if (graph.states.has(name)) {
    throw new GraphError(`duplicate state "${name}"`);
  }
  const declared: StateSpec = { name, ...spec };
  graph.states.set(name, declared);
  return declared;
}

export interface EdgeOptions extends Omit<EdgeSpec, 'name' | 'from' | 'to'> {
  /** Defaults to "<from>-><to>". Name edges explicitly when you want to address
   *  them from a tag: @ui:auth reads far better than @ui:anon->authed. */
  name?: EdgeName;
}

export function edge(
  from: StateName,
  to: StateName,
  options: EdgeOptions,
  graph: Graph = defaultGraph,
): EdgeSpec {
  const name = options.name ?? `${from}->${to}`;
  if (graph.byName.has(name)) {
    throw new GraphError(`duplicate edge "${name}"`);
  }
  if (!options.ui && !options.fast) {
    throw new GraphError(`edge "${name}" declares neither ui() nor fast(); it can never be traversed`);
  }
  const declared: EdgeSpec = { name, from, to, ui: options.ui, fast: options.fast, cost: options.cost };
  graph.edges.push(declared);
  graph.byName.set(name, declared);
  const out = graph.adjacency.get(from);
  if (out) out.push(declared);
  else graph.adjacency.set(from, [declared]);
  return declared;
}

/** Call once after declaration (the starter wires this into support/e2e.ts). */
export function validateGraph(graph: Graph = defaultGraph): void {
  const problems: string[] = [];
  for (const e of graph.edges) {
    if (!graph.states.has(e.from)) problems.push(`edge "${e.name}" leaves undeclared state "${e.from}"`);
    if (!graph.states.has(e.to)) problems.push(`edge "${e.name}" enters undeclared state "${e.to}"`);
  }
  // Only states you can ARRIVE at need an invariant. An origin state (nothing enters
  // it) is never the result of a hop, so demanding an assert() there is ceremony.
  const arrivable = new Set(graph.edges.map((e) => e.to));
  for (const s of graph.states.values()) {
    if (arrivable.has(s.name) && !s.assert) {
      problems.push(
        `state "${s.name}" can be arrived at but declares no assert(); a fast arrival here ` +
          `cannot be verified (see itinerary-layer.md — "Keeping fast mode honest")`,
      );
    }
  }
  if (problems.length) throw new GraphError(`graph validation failed:\n  - ${problems.join('\n  - ')}`);
}

export function resetGraph(graph: Graph = defaultGraph): void {
  graph.states.clear();
  graph.edges.length = 0;
  graph.adjacency.clear();
  graph.byName.clear();
}
