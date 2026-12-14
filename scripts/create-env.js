// Creates .env from .env.example and fills in secrets that are still empty. Keeps existing values.
import console from 'node:console';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const SECRETS = ['ADMIN_TOKEN', 'SESSION_SECRET'];

let env = readFileSync(existsSync('.env') ? '.env' : '.env.example', 'utf8');
for (const name of SECRETS) {
  if (new RegExp(`^${name}=.+$`, 'm').test(env)) continue;
  const line = `${name}=${randomBytes(32).toString('base64url')}`;
  const empty = new RegExp(`^${name}=$`, 'm');
  env = empty.test(env) ? env.replace(empty, line) : `${env.trimEnd()}\n${line}\n`;
  console.log(`Generated ${name}`);
}
writeFileSync('.env', env, { mode: 0o600 });
console.log('.env is ready');
