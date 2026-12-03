import { defineConfig } from '@playwright/test';
import { resolve } from 'node:path';
export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: 'list',
  outputDir: 'test-results/e2e',
  use: { baseURL: 'http://127.0.0.1:3100', viewport: { width: 1440, height: 1000 }, headless: true, screenshot: 'only-on-failure', trace: 'retain-on-failure', actionTimeout: 12_000 },
  webServer: {
    command: 'node server/index.mjs',
    url: 'http://127.0.0.1:3100/api/health',
    reuseExistingServer: false,
    timeout: 30_000,
    env: { PORT: '3100', DEMO_MODE: 'true', NODE_ENV: 'test', ADMIN_PASSWORD: 'SecurePayrollTests@2026!', DATABASE_PATH: resolve(`.e2e/run-${process.pid}.sqlite`) }
  }
});
