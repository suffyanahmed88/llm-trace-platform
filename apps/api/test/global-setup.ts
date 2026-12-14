import { Client } from 'pg';
import { TEST_DATABASE_URL } from './env.js';

/**
 * Creates the test database if it is missing. Nothing is ever dropped or truncated: every test
 * creates its own projects and IDs, so leftovers from earlier runs cannot affect it.
 */
export default async function setup(): Promise<void> {
  const url = new URL(TEST_DATABASE_URL);
  const name = url.pathname.slice(1);
  if (!/^[a-z_]+_test$/.test(name)) {
    throw new Error(`Refusing to use "${name}": the test database name must end in _test`);
  }
  url.pathname = '/postgres';
  const client = new Client({ connectionString: url.toString() });
  await client.connect();
  try {
    const existing = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (existing.rows.length === 0) {
      await client.query(`CREATE DATABASE ${name}`);
    }
  } finally {
    await client.end();
  }
}
