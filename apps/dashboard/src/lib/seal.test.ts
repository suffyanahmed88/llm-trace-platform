import { expect, it } from 'vitest';
import { loadConfig } from './config';
import { openSession, sealSession } from './seal';

const secret = 's'.repeat(32);
const session = { apiKey: 'ltp_secret', projectName: 'Demo', expiresAt: 1_000 };

it('opens what it sealed, without exposing the key in the cookie', () => {
  const sealed = sealSession(session, secret);
  expect(openSession(sealed, secret, 999)).toEqual(session);
  expect(Buffer.from(sealed, 'base64url').toString('latin1')).not.toContain('ltp_secret');
  expect(sealSession(session, secret)).not.toBe(sealed);
});

it('rejects expired, altered and foreign sessions', () => {
  const sealed = sealSession(session, secret);
  const altered = Buffer.from(sealed, 'base64url');
  altered[altered.length - 1] = (altered.at(-1) ?? 0) ^ 1;
  expect(openSession(sealed, secret, 1_000)).toBeUndefined();
  expect(openSession(altered.toString('base64url'), secret, 0)).toBeUndefined();
  expect(openSession(sealed, 'x'.repeat(32), 0)).toBeUndefined();
  expect(openSession(sealed.slice(0, 30), secret, 0)).toBeUndefined();
  expect(openSession('', secret, 0)).toBeUndefined();
});

it('refuses to run without a session secret', () => {
  expect(() => loadConfig({})).toThrow(/SESSION_SECRET/);
  expect(() => loadConfig({ SESSION_SECRET: 'short' })).toThrow(/SESSION_SECRET/);
  expect(() => loadConfig({ SESSION_SECRET: secret, API_URL: 'ftp://x' })).toThrow(/API_URL/);
  expect(loadConfig({ SESSION_SECRET: secret, API_URL: 'http://api:4100/' }).apiUrl).toBe(
    'http://api:4100',
  );
});
