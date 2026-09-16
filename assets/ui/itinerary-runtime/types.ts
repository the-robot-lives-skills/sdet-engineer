/**
 * itinerary-runtime — shared types.
 *
 * See references/ui/itinerary-layer.md for the design rationale behind every
 * decision encoded here. The short version: an itinerary is a PLAN for reaching
 * the state a test is actually about. Hops before the subject are fixture setup
 * and may be fast-forwarded; hops inside the subject are the system under test
 * and never may be.
 */

export type StateName = string;
export type EdgeName = string;

/** Ordered lattice: fast < ui. Overrides raise; the subject floor cannot be lowered. */
export type Mode = 'fast' | 'ui';

export const MODE_RANK: Record<Mode, number> = { fast: 0, ui: 1 };

/** Why a mode was chosen. Surfaced in the per-edge Cypress.log so a failure in
 *  hop 3 is diagnosable instead of a bare timeout. */
export type ModeReason =
  | 'subject-floor'   // edge is inside the declared subject interval — non-negotiable
  | 'call-site'       // .forceUi()/.forceFast() or a {mode} phrase in the step
  | 'edge-tag'        // @ui:<edge> / @fast:<edge>
  | 'scenario-tag'    // @mode:full / @mode:fast
  | 'feature-tag'     // same tags, inherited from Feature/Rule
  | 'env-default'     // ITINERARY_MODE
  | 'no-fast-impl'    // edge declares no fast() — must walk the UI
  | 'irreducible'     // edge declares no ui() — cannot be walked, even under full
  | 'default';        // nothing said otherwise: fast

/** Journey context threaded into every edge implementation. */
export interface Ctx {
  profile?: string;
  scenario?: string;
  [key: string]: unknown;
}

/**
 * Builder arguments are literals or thunks resolved INSIDE .run().
 *
 * This exists to close the residual form of the bug step-libraries.md rejects:
 *   itinerary().as(world.userId)     // world filled by an earlier .then() — STALE
 *   itinerary().as(() => world.userId)  // resolved at run time — correct
 * A synchronous read of an asynchronously-populated binding is the original
 * builder-chain hazard, one layer further from the eye.
 */
export type Thunk<T> = T | ((ctx: Ctx) => T);

/** What a fast() edge hands back, so assertions can read the same source in both
 *  modes rather than asserting fixture data that the UI would never produce. */
export type SeedReceipt = Record<string, unknown>;

export interface EdgeSpec {
  name: EdgeName;
  from: StateName;
  to: StateName;
  /** Walk it for real. Absent => irreducible: full mode cannot exercise this hop. */
  ui?: (ctx: Ctx) => void;
  /** Fast-forward it through a gated fixture seam. Absent => must always walk the UI. */
  fast?: (ctx: Ctx) => void;
  /**
   * Advisory hop weight in ms, used only to pick among interchangeable prologue
   * routes. Being wrong costs seconds, never truth — prologue routes are
   * interchangeable by contract, and the arrival invariant proves the end state.
   */
  cost?: Partial<Record<Mode, number>>;
}

export interface StateSpec {
  name: StateName;
  /** Deep-linkable route this state is reachable at, if any. */
  entry?: string;
  /**
   * Arrival invariant. Runs after arriving via a fast edge, and at the terminal
   * state. MUST use retrying assertions (.should) — never .then + expect, never a
   * conditional. MUST observe the app's own read surface (a real API response or a
   * rendered data-cy-value), and SHOULD touch at least one value the subject reads.
   */
  assert?: () => void;
}

/** An edge that declares no ui(): "an account with three years of billing history".
 *  Full mode cannot exercise it, so full mode must REPORT it rather than pretend. */
export function isIrreducible(edge: EdgeSpec): boolean {
  return typeof edge.ui !== 'function';
}
