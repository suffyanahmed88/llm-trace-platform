import { isDeepStrictEqual } from 'node:util';
import { type Scorer, SCORER_VERSIONS, type ScorerOf } from '@llm-trace/contracts';
import { jsonSchemaProblem } from './json-schema.js';
import { compileSafeRegex } from './safe-regex.js';

/** What is known about the trace that produced an output. */
export interface TraceFacts {
  latencyMs: number;
  /** Sum of the known costs; null if no cost is known. */
  costUsd: string | null;
  unpricedSpans: number;
}

export interface Subject {
  output: unknown;
  /** null if the item has no expected output. */
  expected: unknown;
  /** undefined if the result names no trace, or the trace never arrived. */
  trace: TraceFacts | undefined;
}

/**
 * A scorer that cannot decide reports an error. That is not a score of zero: zero says that the
 * output is wrong, an error says that nobody knows.
 */
export type ScoreOutcome =
  | { state: 'scored'; value: number; passed: boolean; reason: string | null }
  | { state: 'error'; code: string; reason: string };

export type DeterministicScorer = Exclude<Scorer, { type: 'llm_judge' }>;

export const isJudge = (scorer: Scorer): scorer is ScorerOf<'llm_judge'> =>
  scorer.type === 'llm_judge';

/** Only these wait for the trace of a result to be stored. */
export const needsTrace = (scorer: Scorer): boolean =>
  scorer.type === 'latency' || scorer.type === 'cost';

export const scoreError = (code: string, reason: string): ScoreOutcome => ({
  state: 'error',
  code,
  reason,
});

const pass = (reason: string | null = null): ScoreOutcome => ({
  state: 'scored',
  value: 1,
  passed: true,
  reason,
});
const fail = (reason: string): ScoreOutcome => ({
  state: 'scored',
  value: 0,
  passed: false,
  reason,
});

const NO_EXPECTED = scoreError('no_expected_output', 'The dataset item has no expected output');
const NO_TRACE = scoreError(
  'trace_unavailable',
  'The trace of this result did not arrive completely, or the result names none',
);

export function score(scorer: DeterministicScorer, subject: Subject): ScoreOutcome {
  if (scorer.version !== SCORER_VERSIONS[scorer.type]) {
    return scoreError(
      'scorer_version',
      `Version ${scorer.version} of this scorer is no longer available`,
    );
  }
  switch (scorer.type) {
    case 'exact_match':
      return exactMatch(scorer, subject);
    case 'contains':
      return contains(scorer, subject);
    case 'regex':
      return compileSafeRegex(scorer.pattern, scorer)(asText(subject.output))
        ? pass()
        : fail('The output does not match the pattern');
    case 'json':
      return json(scorer, subject);
    case 'numeric':
      return numeric(scorer, subject);
    case 'latency':
      return subject.trace === undefined ? NO_TRACE : latency(scorer, subject.trace);
    case 'cost':
      return subject.trace === undefined ? NO_TRACE : cost(scorer, subject.trace);
  }
}

/** Text stays as it is; any other JSON value is compared in its compact form. */
const asText = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value);

function exactMatch(scorer: ScorerOf<'exact_match'>, { output, expected }: Subject): ScoreOutcome {
  if (expected === null) return NO_EXPECTED;
  const normalize = (value: unknown): unknown => {
    if (typeof value !== 'string') return value;
    const trimmed = scorer.trim ? value.trim() : value;
    return scorer.ignoreCase ? trimmed.toLowerCase() : trimmed;
  };
  return isDeepStrictEqual(normalize(output), normalize(expected))
    ? pass()
    : fail('The output differs from the expected output');
}

function contains(scorer: ScorerOf<'contains'>, { output, expected }: Subject): ScoreOutcome {
  if (scorer.text === undefined && expected === null) return NO_EXPECTED;
  const normalize = (text: string) => (scorer.ignoreCase ? text.toLowerCase() : text);
  const wanted = normalize(scorer.text ?? asText(expected));
  return normalize(asText(output)).includes(wanted)
    ? pass()
    : fail('The output does not contain the text');
}

function json({ schema }: ScorerOf<'json'>, { output }: Subject): ScoreOutcome {
  let value = output;
  if (typeof output === 'string') {
    try {
      value = JSON.parse(output);
    } catch {
      return fail('The output is not valid JSON');
    }
  }
  const problem = schema === undefined ? undefined : jsonSchemaProblem(schema, value);
  return problem === undefined ? pass() : fail(problem);
}

function numeric(scorer: ScorerOf<'numeric'>, { output, expected }: Subject): ScoreOutcome {
  if (expected === null) return NO_EXPECTED;
  const wanted = toNumber(expected);
  if (wanted === undefined) {
    return scoreError('expected_not_numeric', 'The expected output is not a number');
  }
  const actual = toNumber(output);
  if (actual === undefined) return fail('The output is not a number');
  const { absoluteTolerance, relativeTolerance } = scorer;
  const allowed = Math.max(absoluteTolerance, relativeTolerance * Math.abs(wanted));
  const difference = Math.abs(actual - wanted);
  return difference <= allowed
    ? pass()
    : fail(`The output is off by ${Number(difference.toPrecision(6))}`);
}

/** Accepts a number, or text that is nothing but a number. */
function toNumber(value: unknown): number | undefined {
  const isNumeric =
    typeof value === 'string' && /^\s*[+-]?(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?\s*$/i.test(value);
  const number = typeof value === 'number' || isNumeric ? Number(value) : NaN;
  return Number.isFinite(number) ? number : undefined;
}

function latency({ maxMs }: ScorerOf<'latency'>, { latencyMs }: TraceFacts): ScoreOutcome {
  const reason = `The trace took ${Math.round(latencyMs)} ms`;
  return latencyMs <= maxMs ? pass(reason) : fail(reason);
}

function cost({ maxUsd }: ScorerOf<'cost'>, trace: TraceFacts): ScoreOutcome {
  if (trace.unpricedSpans > 0) {
    return scoreError(
      'cost_unknown',
      `${trace.unpricedSpans} model call(s) of the trace have no known cost`,
    );
  }
  // A trace without model calls costs nothing.
  const costUsd = trace.costUsd ?? '0';
  const reason = `The trace cost $${costUsd}`;
  return toUnits(costUsd) <= toUnits(maxUsd) ? pass(reason) : fail(reason);
}

/** A decimal string as a whole number of 10^-10 dollars, the precision of the database. */
function toUnits(usd: string): bigint {
  const [whole = '', fraction = ''] = usd.split('.');
  return BigInt(whole + fraction.padEnd(10, '0'));
}
