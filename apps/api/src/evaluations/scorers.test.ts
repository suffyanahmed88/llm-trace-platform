import { performance } from 'node:perf_hooks';
import { SCORER_VERSIONS, type ScorerInput, scorerInputSchema } from '@llm-trace/contracts';
import { describe, expect, it } from 'vitest';
import { compileSafeRegex } from './safe-regex.js';
import { type DeterministicScorer, score, type Subject } from './scorers.js';

const run = (input: object, subject: Partial<Subject>) => {
  const scorer = scorerInputSchema.parse({ name: 's', ...input });
  return score({ ...scorer, version: SCORER_VERSIONS[scorer.type] } as DeterministicScorer, {
    output: null,
    expected: null,
    trace: undefined,
    ...subject,
  });
};
const passed = (input: object, subject: Partial<Subject>) => {
  const outcome = run(input, subject);
  return outcome.state === 'scored' ? outcome.passed : outcome.code;
};
const isAccepted = (input: Partial<ScorerInput> | object) =>
  scorerInputSchema.safeParse({ name: 's', ...input }).success;

describe('exact_match', () => {
  const type = 'exact_match';
  it.each([
    [{}, 'Paris', 'Paris', true],
    [{}, 'paris', 'Paris', false],
    [{ ignoreCase: true, trim: true }, ' paris\n', 'Paris', true],
    [{}, { b: [1], a: 2 }, { a: 2, b: [1] }, true],
    [{}, '1', 1, false],
    [{}, 'Paris', null, 'no_expected_output'],
  ])('%j: %j against %j', (options, output, expected, result) => {
    expect(passed({ type, ...options }, { output, expected })).toBe(result);
  });
});

describe('contains', () => {
  const type = 'contains';
  it.each([
    [{}, 'It is Paris.', 'Paris', true],
    [{ text: 'sorry', ignoreCase: true }, 'Sorry, no.', null, true],
    [{ text: 'London' }, 'It is Paris.', 'Paris', false],
    [{ text: '"ok":true' }, { ok: true }, null, true],
    [{}, 'It is Paris.', null, 'no_expected_output'],
  ])('%j: %j against %j', (options, output, expected, result) => {
    expect(passed({ type, ...options }, { output, expected })).toBe(result);
  });
});

describe('regex', () => {
  it('searches the output', () => {
    expect(passed({ type: 'regex', pattern: '^\\d{4}$' }, { output: '2026' })).toBe(true);
    expect(passed({ type: 'regex', pattern: 'YES', ignoreCase: true }, { output: 'yes' })).toBe(
      true,
    );
    expect(passed({ type: 'regex', pattern: '^no' }, { output: 'yes' })).toBe(false);
  });

  it('is not slowed down by patterns that make a backtracking engine hang', () => {
    const start = performance.now();
    for (const pattern of ['^(a+)+$', '^(a|aa)+$', '(.*a){12}$']) {
      expect(passed({ type: 'regex', pattern }, { output: `${'a'.repeat(50_000)}!` })).toBe(false);
    }
    expect(performance.now() - start).toBeLessThan(5_000);
  });

  it.each(['(a{100}){100}', '(a)\\1', '(?=a)', '('])('refuses %s', (pattern) => {
    expect(() => compileSafeRegex(pattern, { ignoreCase: false })).toThrow();
  });
});

describe('json', () => {
  const type = 'json';
  const schema = {
    type: 'object',
    required: ['category'],
    additionalProperties: false,
    properties: {
      category: { enum: ['billing', 'other'] },
      tags: { type: 'array', maxItems: 2, items: { type: 'string', minLength: 2 } },
      confidence: { type: ['number', 'null'], minimum: 0, maximum: 1 },
    },
  };

  it('accepts JSON text and JSON values', () => {
    expect(passed({ type }, { output: '{"a":1}' })).toBe(true);
    expect(passed({ type }, { output: { a: 1 } })).toBe(true);
    expect(passed({ type }, { output: 'Sure! {"a":1}' })).toBe(false);
  });

  it.each([
    [{ category: 'billing', tags: ['ab'], confidence: 0.5 }, null],
    [{ category: 'other', confidence: null }, null],
    ['text', '$ is not of type object'],
    [{}, '$ has no property "category"'],
    [{ category: 'spam' }, '$.category is not one of the allowed values'],
    [{ category: 'other', extra: 1 }, '$ has an unexpected property "extra"'],
    [{ category: 'other', tags: ['ab', 'c'] }, 'the length of $.tags[1] is below 2'],
    [{ category: 'other', tags: ['ab', 'cd', 'ef'] }, 'the length of $.tags is above 2'],
    [{ category: 'other', confidence: 1.5 }, '$.confidence is above 1'],
  ])('checks %j', (output, reason) => {
    expect(run({ type, schema }, { output: JSON.stringify(output) })).toMatchObject({ reason });
  });

  it('is not confused by properties that every object inherits', () => {
    const inherited = { type: 'object', required: ['constructor'] };
    expect(passed({ type, schema: inherited }, { output: {} })).toBe(false);
  });

  it('refuses a schema with keywords that it would not check', () => {
    expect(isAccepted({ type, schema })).toBe(true);
    expect(isAccepted({ type, schema: { pattern: '(a+)+$' } })).toBe(false);
    expect(isAccepted({ type, schema: { properties: { a: { $ref: '#' } } } })).toBe(false);
  });
});

describe('numeric', () => {
  const type = 'numeric';
  it.each([
    [{}, '42', 42, true],
    [{}, 42.1, 42, false],
    [{ absoluteTolerance: 0.5 }, 42.5, '42', true],
    [{ relativeTolerance: 0.01 }, -101, -100, true],
    [{ relativeTolerance: 0.01 }, -101.1, -100, false],
    [{ absoluteTolerance: 5 }, 'about 42', 42, false],
    [{}, '1e400', 42, false],
    [{}, '42', 'many', 'expected_not_numeric'],
    [{}, '42', null, 'no_expected_output'],
  ])('%j: %j against %j', (options, output, expected, result) => {
    expect(passed({ type, ...options }, { output, expected })).toBe(result);
  });
});

describe('latency and cost', () => {
  const trace = { latencyMs: 1_500, costUsd: '0.0012', unpricedSpans: 0 };
  const latency = { type: 'latency', maxMs: 1_500 };
  const cost = { type: 'cost', maxUsd: '0.0012' };

  it('passes up to and including the limit', () => {
    expect(passed(latency, { trace })).toBe(true);
    expect(passed(latency, { trace: { ...trace, latencyMs: 1_501 } })).toBe(false);
    expect(passed(cost, { trace })).toBe(true);
    expect(passed(cost, { trace: { ...trace, costUsd: '0.0012000001' } })).toBe(false);
    expect(passed(cost, { trace: { ...trace, costUsd: null } })).toBe(true);
  });

  it('reports an error instead of guessing', () => {
    expect(passed(latency, {})).toBe('trace_unavailable');
    expect(passed(cost, {})).toBe('trace_unavailable');
    expect(passed(cost, { trace: { ...trace, unpricedSpans: 1 } })).toBe('cost_unknown');
  });
});

it('does not score with another version than the run asked for', () => {
  const old = { name: 's', type: 'json', version: 0 } as const;
  expect(score(old, { output: '{}', expected: null, trace: undefined })).toMatchObject({
    state: 'error',
    code: 'scorer_version',
  });
});
