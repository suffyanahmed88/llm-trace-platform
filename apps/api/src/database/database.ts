import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { Pool, type PoolClient, type QueryResultRow, TypeOverrides, types } from 'pg';
import { CORE_CONFIG, type CoreConfig } from '../config/config.js';

/** Timestamps leave the database as ISO 8601 UTC strings, the form used by the API and cursors. */
const typeOverrides = new TypeOverrides();
typeOverrides.setTypeParser(types.builtins.TIMESTAMPTZ, (value) => new Date(value).toISOString());

export interface Queryable {
  query<Row extends QueryResultRow>(text: string, values?: unknown[]): Promise<{ rows: Row[] }>;
}

@Injectable()
export class Database implements Queryable, OnApplicationShutdown {
  private readonly logger = new Logger(Database.name);
  private readonly pool: Pool;

  constructor(@Inject(CORE_CONFIG) config: CoreConfig) {
    this.pool = new Pool({
      connectionString: config.DATABASE_URL,
      max: config.DATABASE_POOL_MAX,
      connectionTimeoutMillis: 5_000,
      statement_timeout: 15_000,
      // Client-side limit, for when the server or the network stops responding.
      query_timeout: 20_000,
      application_name: 'llm-trace',
      types: typeOverrides,
    });
    // An idle client losing its connection emits here; unhandled, it would crash the process.
    this.pool.on('error', (error) => {
      this.logger.error({ err: error }, 'Idle Postgres client failed');
    });
  }

  async query<Row extends QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: Row[] }> {
    return this.pool.query<Row>(text, values);
  }

  async transaction<T>(work: (client: Queryable) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let broken: Error | undefined;
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      broken = await rollback(client);
      throw error;
    } finally {
      // Passing an error removes a client with unknown transaction state from the pool.
      client.release(broken);
    }
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}

/** The row of a statement that always returns one. */
export function single<Row>(rows: Row[]): Row {
  const row = rows[0];
  if (row === undefined) throw new Error('The statement returned no row');
  return row;
}

async function rollback(client: PoolClient): Promise<Error | undefined> {
  try {
    await client.query('ROLLBACK');
    return undefined;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}
