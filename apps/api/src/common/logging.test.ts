import { DatabaseError } from 'pg';
import { describe, expect, it } from 'vitest';
import { describeError } from './logging.js';

describe('describeError', () => {
  it('drops row values that Postgres quotes in its messages', () => {
    const error = new DatabaseError('invalid input syntax: "my private prompt"', 1, 'error');
    error.code = '22P02';
    error.detail = 'Failing row contains (my private prompt)';
    error.constraint = 'spans_pkey';

    const described = describeError(error);

    expect(described).toMatchObject({ code: '22P02', constraint: 'spans_pkey' });
    expect(described.stack).toContain('    at ');
    expect(JSON.stringify(described)).not.toContain('private prompt');
  });

  it('keeps the message and code of ordinary errors', () => {
    const error = Object.assign(new Error('connect failed'), { code: 'ECONNREFUSED' });
    expect(describeError(error)).toMatchObject({
      type: 'Error',
      message: 'connect failed',
      code: 'ECONNREFUSED',
    });
  });
});
