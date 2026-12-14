import { DatabaseError } from 'pg';
import { describe, expect, it } from 'vitest';
import { isPermanent } from './ingest.worker.js';

const databaseError = (code: string) =>
  Object.assign(new DatabaseError('message', 1, 'error'), { code });

describe('isPermanent', () => {
  it.each(['22P02', '23503', '42703'])('does not retry %s', (code) => {
    expect(isPermanent(databaseError(code))).toBe(true);
  });

  it.each(['40001', '40P01', '53300', '57P01', '08006'])('retries %s', (code) => {
    expect(isPermanent(databaseError(code))).toBe(false);
  });

  it('retries errors that did not come from Postgres, such as a lost connection', () => {
    expect(isPermanent(new Error('Connection terminated unexpectedly'))).toBe(false);
  });
});
