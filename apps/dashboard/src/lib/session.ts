import 'server-only';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import { loadConfig } from './config';
import { openSession, sealSession, type Session } from './seal';

const COOKIE = 'llmtrace_session';
const LIFETIME_SECONDS = 12 * 60 * 60;

/** HttpOnly keeps the cookie away from page scripts; the API key inside it is encrypted as well. */
export async function createSession(apiKey: string, projectName: string): Promise<void> {
  const expiresAt = Date.now() + LIFETIME_SECONDS * 1000;
  const sealed = sealSession(
    { apiKey, projectName, expiresAt },
    loadConfig(process.env).sessionSecret,
  );
  (await cookies()).set(COOKIE, sealed, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: LIFETIME_SECONDS,
  });
}

export async function deleteSession(): Promise<void> {
  (await cookies()).delete(COOKIE);
}

/** Sends visitors without a valid session to the sign-in page. */
export const requireSession = cache(async (): Promise<Session> => {
  const sealed = (await cookies()).get(COOKIE)?.value;
  const session =
    sealed === undefined
      ? undefined
      : openSession(sealed, loadConfig(process.env).sessionSecret, Date.now());
  if (session === undefined) redirect('/login');
  return session;
});
