import { join } from 'node:path';
import { runner } from 'node-pg-migrate';

// Resolves to apps/api/migrations from both src/ and dist/.
const MIGRATIONS_DIR = join(import.meta.dirname, '..', '..', 'migrations');

/**
 * Applies pending migrations. They run in one transaction under an advisory lock, so a failed
 * deployment changes nothing and concurrent deployments cannot interleave.
 */
export async function migrate(
  databaseUrl: string,
  log: (message: string) => void = () => undefined,
): Promise<string[]> {
  const applied = await runner({
    databaseUrl,
    dir: MIGRATIONS_DIR,
    direction: 'up',
    migrationsTable: 'schema_migrations',
    log,
  });
  return applied.map((migration) => migration.name);
}
