/// <reference types="cypress" />
/**
 * itinerary-runtime — the executor.
 *
 * This is the ONLY file that enqueues Cypress commands. Everything upstream of it
 * is plain data, which is precisely why the fluent builder escapes the hazards
 * step-libraries.md rejects: nothing runs at chain-build time, no element
 * reference is ever held, and ordering is the queue's, not the chain's.
 *
 * Observability is not optional here. .run() collapses N hops into one command
 * sequence; without a per-hop log naming the edge, the resolved mode, AND why that
 * mode was chosen, a failure in hop 3 surfaces as a bare timeout and diagnosis is
 * strictly worse than the flat beforeEach this replaces.
 */

import type { Ctx, Mode, StateSpec, Thunk } from './types';
import type { Graph } from './graph';
import { describePlan, type Plan, type ResolvedEdge } from './resolve';

export function resolveThunk<T>(value: Thunk<T>, ctx: Ctx): T {
  return typeof value === 'function' ? (value as (c: Ctx) => T)(ctx) : value;
}

function logHop(resolved: ResolvedEdge): void {
  Cypress.log({
    name: 'itinerary',
    displayName: `hop:${resolved.mode}`,
    message: `${resolved.edge.name} — ${resolved.reason}`,
    consoleProps: () => ({
      Edge: resolved.edge.name,
      From: resolved.edge.from,
      To: resolved.edge.to,
      Mode: resolved.mode,
      'Chosen because': resolved.reason,
      'In subject': resolved.inSubject,
    }),
  });
}

/**
 * Arrival invariants run after a FAST arrival, and at the terminal state.
 *
 * Not after every ui hop: with testIsolation on, that would be k extra round
 * trips on every test, and a ui edge already asserted its own structural
 * postconditions (index.md — the layer contract). A fast hop asserted nothing,
 * which is exactly why it needs checking.
 */
function shouldAssert(state: StateSpec | undefined, mode: Mode, isTerminal: boolean): boolean {
  if (!state?.assert) return false;
  return mode === 'fast' || isTerminal;
}

export interface RunOptions {
  graph: Graph;
  plan: Plan;
  ctx: Ctx;
}

export function runPlan({ graph, plan, ctx }: RunOptions): void {
  Cypress.log({
    name: 'itinerary',
    displayName: 'itinerary',
    message: describePlan(plan),
    consoleProps: () => ({
      Route: describePlan(plan),
      Context: ctx,
      'Irreducible hops': plan.irreducible.map((e) => e.name),
    }),
  });

  if (plan.irreducible.length) {
    // Full mode that silently skips hops it cannot walk is not full mode.
    cy.log(
      `**itinerary: ${plan.irreducible.length} irreducible hop(s)** — ` +
        `${plan.irreducible.map((e) => e.name).join(', ')} declare no ui() and ran fast`,
    );
  }

  plan.edges.forEach((resolved, i) => {
    const isTerminal = i === plan.edges.length - 1;
    const target = graph.states.get(resolved.edge.to);

    logHop(resolved);

    const impl = resolved.mode === 'ui' ? resolved.edge.ui : resolved.edge.fast;
    if (!impl) {
      throw new Error(
        `[itinerary] edge "${resolved.edge.name}" resolved to ${resolved.mode} but declares no ${resolved.mode}()`,
      );
    }
    impl(ctx);

    // A fast hop skipped the navigation the UI would have done, so enter the
    // state at its deep link before checking that we actually arrived.
    if (resolved.mode === 'fast' && isTerminal && target?.entry) {
      cy.visit(target.entry);
    }

    if (shouldAssert(target, resolved.mode, isTerminal)) {
      target!.assert!();
    }
  });
}
