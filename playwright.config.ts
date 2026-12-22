// The app's end-to-end suite (IR-15), in Chromium: `npx playwright test` from the repository's root. Its global
// setup builds and starts mosaic-api, PostgreSQL and a fake Heimdall in containers (Docker is needed) and serves
// the web app's production build; they stop when the run ends. apps/app/e2e/support/mosaic-api-image.ts says where
// mosaic-api comes from (MOSAIC_API_IMAGE, MOSAIC_API_SOURCE, or a shallow clone of MOSAIC_API_GIT_URL at
// MOSAIC_API_REF). It also runs the CLI's journeys against the same server (apps/cli/e2e/server), with the
// executable built first (`npm run build:cli`).
import { defineConfig, devices } from '@playwright/test';

import { WEB_ORIGIN } from './apps/app/e2e/support/web-origin';

export default defineConfig({
  testDir: 'apps/app/e2e',
  outputDir: 'apps/app/e2e/.build/test-results',
  globalSetup: './apps/app/e2e/global-setup.ts',
  // A cap against a hung run, not a budget: it counts the setup, which builds mosaic-api's image in minutes,
  // and every journey one after another, about 20 minutes on Jenkins at 155 journeys. Each journey has its own
  // timeout below.
  globalTimeout: 60 * 60_000,
  timeout: 60_000,
  // Each check of a journey waits up to this long. On a CI host shared by several checks the app answers far slower
  // than alone: the 5 s default failed journeys whose step only took longer (organize-the-vault, create-a-note). A
  // wrong answer still fails as soon as the wait ends; a right one passes as soon as it shows.
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  forbidOnly: true,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: WEB_ORIGIN,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] }, testIgnore: /server-stopped\.spec\.ts$/u },
    // The CLI's journeys against the server: the built executable (npm run build:cli), no browser.
    { name: 'cli', testDir: 'apps/cli/e2e/server' },
    // Stops mosaic-api for the rest of the run, so it runs after every other journey.
    {
      name: 'chromium-server-stopped',
      use: { ...devices['Desktop Chrome'] },
      testMatch: /server-stopped\.spec\.ts$/u,
      dependencies: ['chromium', 'cli'],
    },
  ],
});
