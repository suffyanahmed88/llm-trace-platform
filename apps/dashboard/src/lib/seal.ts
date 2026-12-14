import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

export interface Session {
  apiKey: string;
  projectName: string;
  /** Milliseconds since the epoch. Checked here because clients can keep a cookie for longer. */
  expiresAt: number;
}

const IV_BYTES = 12;
const TAG_BYTES = 16;

// The secret is already high-entropy; this only gives it the length that AES-256 needs.
const deriveKey = (secret: string) => createHash('sha256').update(secret).digest();

/** Encrypts and authenticates a session, so a leaked or altered cookie reveals and grants nothing. */
export function sealSession(session: Session, secret: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', deriveKey(secret), iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(session), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
}

/** Undefined if the value was altered, sealed with another secret, or has expired. */
export function openSession(sealed: string, secret: string, now: number): Session | undefined {
  try {
    const bytes = Buffer.from(sealed, 'base64url');
    const decipher = createDecipheriv(
      'aes-256-gcm',
      deriveKey(secret),
      bytes.subarray(0, IV_BYTES),
      {
        authTagLength: TAG_BYTES,
      },
    );
    decipher.setAuthTag(bytes.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    const text = Buffer.concat([
      decipher.update(bytes.subarray(IV_BYTES + TAG_BYTES)),
      decipher.final(),
    ]).toString('utf8');
    const session = JSON.parse(text) as Session;
    return session.expiresAt > now ? session : undefined;
  } catch {
    return undefined;
  }
}
