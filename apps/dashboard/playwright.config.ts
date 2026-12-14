import { defineConfig, devices } from '@playwright/test';

/** Runs against a stack that is already up: "npm run stack:up", or the processes started by hand. */
export default defineConfig({
  testDir: 'e2e',
  workers: 2,
  forbidOnly: process.env.CI !== undefined,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: 'http://localhost:4101',
    trace: 'retain-on-failure',
    // Set PLAYWRIGHT_CHANNEL=chrome to use an installed Chrome instead of downloading a browser.
    ...(process.env.PLAYWRIGHT_CHANNEL !== undefined && {
      channel: process.env.PLAYWRIGHT_CHANNEL,
    }),
  },
  projects: [
    { name: 'desktop-light', use: { ...devices['Desktop Chrome'], colorScheme: 'light' } },
    { name: 'mobile-dark', use: { ...devices['Pixel 7'], colorScheme: 'dark' } },
  ],
});
