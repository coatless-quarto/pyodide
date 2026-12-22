import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests/_e2e',
  globalSetup: './tests/_e2e/global-setup.js',
  timeout: 180000,
  expect: { timeout: 120000 },
  retries: 1,
  workers: 2,
  use: { headless: true },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    // Firefox runs the few tests most likely to differ between browsers.
    { name: 'firefox', use: { browserName: 'firefox' }, grep: /@firefox/ },
  ],
})
