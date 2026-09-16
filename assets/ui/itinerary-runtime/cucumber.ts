/**
 * itinerary-runtime — the Cucumber overlay.
 *
 * The idea in one line: THE SENTENCE CARRIES THE MODE, so a reader of the .feature
 * sees the intent without knowing this runtime exists.
 *
 * Three surfaces, in precedence order:
 *   1. the step phrase        Given a shopper with a filled cart, through the UI
 *   2. an edge-scoped tag     @ui:auth
 *   3. a scenario/feature tag @mode:full
 *
 * Surface 1 has a zero-vocabulary form that is the primary one: declarative vs
 * imperative Given. "with a filled cart" is a claim about the world — I don't care
 * how — so it is fast-eligible. "who fills their cart" is a claim about doing, so
 * it walks the UI. Two phrasings, one edge, its two implementations. This reuses a
 * distinction good Gherkin already makes rather than inventing one.
 */

import type { EdgeName, Mode } from './types';
import { defaultGraph, GraphError, type Graph } from './graph';
import { isAtOrAfter } from './resolve';
import type { ModeOverrides, Subject } from './resolve';
import { isIrreducible } from './types';

/* ------------------------------------------------------- the {mode} parameter */

/**
 * Register once, then any step may opt into an explicit mode:
 *   Given('a returning shopper with a filled cart( {mode})', (mode?: Mode) => ...)
 *
 * Import defineParameterType from '@badeball/cypress-cucumber-preprocessor' at the
 * call site; it is passed in so this module stays dependency-free and testable.
 */
export function registerModeParameter(
  defineParameterType: (definition: {
    name: string;
    regexp: RegExp;
    transformer: (value: string) => unknown;
  }) => void,
): void {
  defineParameterType({
    name: 'mode',
    regexp: /through the UI|via the API/,
    transformer: (value: string): Mode => (value.includes('UI') ? 'ui' : 'fast'),
  });
}

/* --------------------------------------------------------------- tag parsing */

export interface ParsedTags {
  overrides: ModeOverrides;
  /** From @subject:<state>. Overrides grammar-inferred subject. */
  subject?: Subject;
}

const MODE_TAG = /^@mode:(full|ui|fast)$/;
const EDGE_TAG = /^@(ui|fast):(.+)$/;
const SUBJECT_TAG = /^@subject:(.+)$/;

/**
 * @param featureTags tags on the Feature or Rule (inherited, lower precedence)
 * @param scenarioTags tags on the Scenario itself
 */
export function parseTags(scenarioTags: string[], featureTags: string[] = []): ParsedTags {
  const edgeTags: Partial<Record<EdgeName, Mode>> = {};
  let scenario: Mode | undefined;
  let feature: Mode | undefined;
  let subject: Subject | undefined;

  const readModeTag = (tag: string): Mode | undefined => {
    const m = MODE_TAG.exec(tag);
    if (!m) return undefined;
    return m[1] === 'fast' ? 'fast' : 'ui';
  };

  for (const tag of featureTags) {
    feature = readModeTag(tag) ?? feature;
  }

  for (const tag of scenarioTags) {
    scenario = readModeTag(tag) ?? scenario;

    const edgeMatch = EDGE_TAG.exec(tag);
    if (edgeMatch && !MODE_TAG.test(tag) && !SUBJECT_TAG.test(tag)) {
      edgeTags[edgeMatch[2]] = edgeMatch[1] === 'ui' ? 'ui' : 'fast';
    }

    const subjectMatch = SUBJECT_TAG.exec(tag);
    if (subjectMatch) {
      const [from, to] = subjectMatch[1].split('..');
      subject = { from, to };
    }
  }

  return { overrides: { edgeTags, scenario, feature }, subject };
}

/* -------------------------------------------------- subject inference + lints */

export type Keyword = 'Given' | 'When' | 'Then';

export interface BoundStep {
  keyword: Keyword;
  text: string;
  /** The edge this step routes to, if it routes to one at all. */
  edge?: EdgeName;
}

/**
 * Grammar supplies a DEFAULT subject, never a rule.
 *
 * "The first When marks the subject" fails in the dangerous direction: a scenario
 * whose subject is add-to-cart, written `Given I have added a stove to my cart`,
 * would fast-forward the very thing under test and pass green. So the inference is
 * a default that @subject:<state> overrides, and lintSteps() below turns the
 * dangerous shapes into errors rather than silent green.
 */
export function inferSubject(steps: BoundStep[], graph: Graph = defaultGraph): Subject | undefined {
  const firstWhenWithEdge = steps.find((s) => s.keyword === 'When' && s.edge);
  if (!firstWhenWithEdge?.edge) return undefined;
  const edge = graph.byName.get(firstWhenWithEdge.edge);
  if (!edge) throw new GraphError(`step "${firstWhenWithEdge.text}" names unknown edge "${firstWhenWithEdge.edge}"`);
  return { from: edge.from };
}

export interface LintProblem {
  step: BoundStep;
  rule: 'given-without-fast' | 'when-in-prologue';
  message: string;
}

/**
 * The two rules that keep the grammar honest.
 *
 * given-without-fast — a declarative Given promises "I don't care how", but an
 *   edge with no fast() can only be walked. The scenario silently pays full UI
 *   cost. Either give the edge a fast() or rephrase the Given imperatively so the
 *   reader knows what it costs.
 *
 * when-in-prologue — a When bound to an edge the subject inference classed as
 *   prologue means the thing under test is about to be fast-forwarded. This is the
 *   silent-green failure; it must never be a warning.
 */
export function lintSteps(
  steps: BoundStep[],
  subject: Subject | undefined,
  graph: Graph = defaultGraph,
): LintProblem[] {
  const problems: LintProblem[] = [];
  const subjectStart = subject?.from;

  for (const step of steps) {
    if (!step.edge) continue;
    const edge = graph.byName.get(step.edge);
    if (!edge) continue;

    if (step.keyword === 'Given' && !edge.fast) {
      problems.push({
        step,
        rule: 'given-without-fast',
        message:
          `Given "${step.text}" routes to edge "${edge.name}", which declares no fast(). ` +
          `It will walk the UI on every run. Add a fast() implementation, or rephrase the ` +
          `step imperatively so the cost is visible to the reader.`,
      });
    }

    if (step.keyword === 'When' && subjectStart && !isAtOrAfter(graph, subjectStart, edge.from)) {
      problems.push({
        step,
        rule: 'when-in-prologue',
        message:
          `When "${step.text}" routes to edge "${edge.name}", which falls before the subject ` +
          `(${subjectStart}). The system under test would be fast-forwarded. Tag the scenario ` +
          `@subject:${edge.from} to say what it is actually about.`,
      });
    }
  }
  return problems;
}

export function assertNoLintProblems(problems: LintProblem[], strict = true): void {
  if (problems.length === 0) return;
  const rendered = problems.map((p) => `  - [${p.rule}] ${p.message}`).join('\n');
  const message = `[itinerary] Gherkin lint:\n${rendered}`;
  if (strict) throw new Error(message);
  // eslint-disable-next-line no-console
  console.warn(message);
}

export function isIrreducibleEdge(name: EdgeName, graph: Graph = defaultGraph): boolean {
  const edge = graph.byName.get(name);
  return edge ? isIrreducible(edge) : false;
}
