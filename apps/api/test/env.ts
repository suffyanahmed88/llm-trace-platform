import {
  type ApiConfig,
  loadApiConfig,
  loadWorkerConfig,
  type WorkerConfig,
} from '../src/config/config.js';

export const TEST_DATABASE_URL =
  process.env['TEST_DATABASE_URL'] ?? 'postgres://llmtrace:llmtrace@localhost:55432/llmtrace_test';

const TEST_REDIS_URL = process.env['TEST_REDIS_URL'] ?? 'redis://localhost:56379/1';

export const ADMIN_TOKEN = 'test-only-admin-token-0123456789abcdef';

/** One configuration for the API and its worker, so that they share a queue. */
export function testConfig(overrides: Record<string, string> = {}): ApiConfig & WorkerConfig {
  const env = {
    NODE_ENV: 'test',
    LOG_LEVEL: process.env['TEST_LOG_LEVEL'] ?? 'silent',
    DATABASE_URL: TEST_DATABASE_URL,
    REDIS_URL: TEST_REDIS_URL,
    // Every test file gets its own queue and rate-limit keys.
    REDIS_PREFIX: `test-${crypto.randomUUID()}`,
    ADMIN_TOKEN,
    INGEST_RETRY_DELAY_MS: '20',
    // The sweep finds the work of every project in the database, also that of other test files.
    // Tests that need it set a short interval.
    EVALUATION_SWEEP_INTERVAL_MS: '3600000',
    JUDGE_RETRY_DELAY_MS: '1',
    ...overrides,
  };
  return { ...loadWorkerConfig(env), ...loadApiConfig(env) };
}
