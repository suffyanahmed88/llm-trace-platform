import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { conditions: ['@llm-trace/source'] },
  ssr: { resolve: { conditions: ['@llm-trace/source'] } },
  test: {
    maxWorkers: 4,
    projects: [
      {
        extends: true,
        test: { name: 'unit', include: ['src/**/*.test.ts'] },
      },
      {
        extends: true,
        test: {
          name: 'integration',
          include: ['test/**/*.test.ts'],
          globalSetup: ['test/global-setup.ts'],
          testTimeout: 20_000,
          hookTimeout: 30_000,
        },
      },
    ],
  },
});
