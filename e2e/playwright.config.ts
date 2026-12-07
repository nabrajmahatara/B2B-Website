// End-to-end suite: the real apps in a real browser, against the development MongoDB and Redis (Docker).
// Running dev servers are reused; otherwise Playwright starts them and stops them afterwards.
import { defineConfig, devices } from '@playwright/test';

const server = (command: string, url: string, env?: Record<string, string>) => ({ command, url, env, cwd: '..', reuseExistingServer: true, timeout: 120_000 });

export default defineConfig({
  testDir: './tests',
  globalSetup: './global-setup.ts',
  // One worker: the suite shares two prepared stores, and the admin test suspends one of them.
  workers: 1,
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    // E2E_BROWSER_CHANNEL=msedge (or chrome) uses an installed browser; unset uses Playwright's Chromium
    // (install it once with: pnpm --filter @platform/e2e exec playwright install chromium).
    ...devices['Desktop Chrome'],
    channel: process.env.E2E_BROWSER_CHANNEL || undefined,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: [
    // When Playwright starts the API itself, Khalti goes to the suite's stand-in (khalti-mock.ts).
    server('pnpm --filter @platform/api dev', 'http://127.0.0.1:4000/healthz', { KHALTI_BASE_URL: 'http://127.0.0.1:4010/api/v2' }),
    server('pnpm --filter @platform/web-store dev', 'http://localhost:5173'),
    server('pnpm --filter @platform/dashboard dev', 'http://localhost:5174'),
    server('pnpm --filter @platform/platform-admin dev', 'http://localhost:5175'),
  ],
});
