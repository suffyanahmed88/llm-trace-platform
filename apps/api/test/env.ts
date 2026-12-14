import { loadApiConfig, type ApiConfig } from '../src/config/config.js';

export const TEST_DATABASE_URL =
  process.env['TEST_DATABASE_URL'] ?? 'postgres://llmtrace:llmtrace@localhost:55432/llmtrace_test';

const TEST_REDIS_URL = process.env['TEST_REDIS_URL'] ?? 'redis://localhost:56379/1';

export const ADMIN_TOKEN = 'test-only-admin-token-0123456789abcdef';

export function testConfig(overrides: Record<string, string> = {}): ApiConfig {
  return loadApiConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: process.env['TEST_LOG_LEVEL'] ?? 'silent',
    DATABASE_URL: TEST_DATABASE_URL,
    REDIS_URL: TEST_REDIS_URL,
    // Every test file gets its own queue and rate-limit keys.
    REDIS_PREFIX: `test-${crypto.randomUUID()}`,
    ADMIN_TOKEN,
    ...overrides,
  });
}
