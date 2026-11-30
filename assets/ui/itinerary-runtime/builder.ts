/// <reference types="cypress" />
/**
 * itinerary-runtime — the fluent surface.
 *
 * Every method returns a new plan description. NOTHING is enqueued until .run().
 * That is the whole discriminator against the builder chains step-libraries.md
 * rejects: this chain operates on plain data, holds no element references, and
 * makes no ordering promise the command queue does not already make.
 */

import type { Ctx, EdgeName, Mode, StateName, Thunk } from './types';
import { defaultGraph, type Graph } from './graph';
import { planRoute, resolvePath, type ModeOverrides, type Plan, type Subject } from './resolve';
import { resolveThunk, runPlan } from './run';

function envMode(): Mode | undefined {
  const raw =
    (typeof Cypress !== 'undefined' ? (Cypress.env('ITINERARY_MODE') as string | undefined) : undefined) ??
    undefined;
  if (raw === 'full' || raw === 'ui') return 'ui';
  if (raw === 'fast') return 'fast';
  return undefined;
}

export interface ItineraryOptions {
  graph?: Graph;
  origin?: StateName;
  overrides?: ModeOverrides;
}

export class Itinerary {
  private readonly graph: Graph;
  private origin: StateName;
  private target?: StateName;
  private subjectSpec?: Subject;
  private waypoints: StateName[] = [];
  private ctxThunks: Array<[string, Thunk<unknown>]> = [];
  private overrides: ModeOverrides;

  constructor(options: ItineraryOptions = {}) {
    this.graph = options.graph ?? defaultGraph;
    this.origin = options.origin ?? 'anon';
    this.overrides = { env: envMode(), ...options.overrides };
  }

  /** Who is travelling. Literal or thunk — see Thunk<T> in types.ts. */
  as(profile: Thunk<string>): this {
    this.ctxThunks.push(['profile', profile]);
    return this;
  }

  /** Which seeded world. Literal or thunk. */
  with(scenario: Thunk<string>): this {
    this.ctxThunks.push(['scenario', scenario]);
    return this;
  }

  set(key: string, value: Thunk<unknown>): this {
    this.ctxThunks.push([key, value]);
    return this;
  }

  from(state: StateName): this {
    this.origin = state;
    return this;
  }

  /** Search the prologue for a route to this state. */
  reach(state: StateName): this {
    this.target = state;
    return this;
  }

  /** Pin intermediate states when the route must pass through them. */
  through(...states: StateName[]): this {
    this.waypoints.push(...states);
    return this;
  }

  /**
   * Declare the interval that IS the system under test. Omit it when the spec body
   * performs the subject — then the whole itinerary is prologue, the common case.
   */
  subject(from: StateName, to?: StateName): this {
    this.subjectSpec = { from, to };
    return this;
  }

  /** Raise one hop to ui. A no-op on subject edges, which are already ui. */
  forceUi(...edges: EdgeName[]): this {
    return this.force('ui', edges);
  }

  /** Lower one hop to fast. Cannot reach subject edges — the floor holds. */
  forceFast(...edges: EdgeName[]): this {
    return this.force('fast', edges);
  }

  private force(mode: Mode, edges: EdgeName[]): this {
    const callSite = { ...(this.overrides.callSite ?? {}) };
    for (const name of edges) callSite[name] = mode;
    this.overrides = { ...this.overrides, callSite };
    return this;
  }

  /** Merge tag-derived overrides (see cucumber.ts). */
  withOverrides(extra: ModeOverrides): this {
    this.overrides = {
      ...this.overrides,
      ...extra,
      callSite: { ...(this.overrides.callSite ?? {}), ...(extra.callSite ?? {}) },
      edgeTags: { ...(this.overrides.edgeTags ?? {}), ...(extra.edgeTags ?? {}) },
    };
    return this;
  }

  /** Resolve without executing — what the unit tests and the linter use. */
  plan(_ctx: Ctx = {}): Plan {
    if (!this.target) throw new Error('[itinerary] no target: call .reach(state) before .plan()/.run()');

    // Each leg is routed independently, then the legs are CONCATENATED and resolved
    // as one path. Resolving per leg would evaluate the subject interval against a
    // partial route and throw "not on the route" whenever the subject spans a
    // waypoint.
    const legs = [this.origin, ...this.waypoints, this.target];
    const planningMode = this.overrides.env ?? 'fast';
    const path = [];
    for (let i = 0; i < legs.length - 1; i += 1) {
      path.push(...planRoute(this.graph, legs[i], legs[i + 1], planningMode));
    }

    return resolvePath(path, this.origin, this.target, {
      subject: this.subjectSpec,
      overrides: this.overrides,
    });
  }

  /**
   * Context thunks resolve in DECLARATION ORDER, each against the keys set before it.
   * `.set('b', (ctx) => ctx.a)` sees `a` only if `.as(...)`/`.set('a', ...)` came first;
   * a thunk can never read a key declared after it. Order your builder calls to match
   * the dependency, or compute the value in one thunk.
   */
  private context(): Ctx {
    const ctx: Ctx = {};
    for (const [key, value] of this.ctxThunks) ctx[key] = resolveThunk(value, ctx);
    return ctx;
  }

  /** The only call that enqueues anything. */
  run(): void {
    const ctx = this.context();
    runPlan({ graph: this.graph, plan: this.plan(ctx), ctx });
  }
}

export function itinerary(options: ItineraryOptions = {}): Itinerary {
  return new Itinerary(options);
}
