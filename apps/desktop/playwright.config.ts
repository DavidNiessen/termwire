// SPDX-License-Identifier: GPL-3.0-or-later
import { defineConfig, devices } from '@playwright/test';

// `PW_PORT` runs the mock UI on another port (e.g. next to a running `pnpm dev`).
const port = Number(process.env.PW_PORT ?? 1420);
const url = `http://localhost:${String(port)}`;

/**
 * End-to-end tests of the UI against the in-browser mock core (no Tauri runtime needed).
 * Native end-to-end tests of the packaged app run in the release smoke tests.
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: url,
    trace: 'off',
    // Allows reusing a system Chromium (e.g. in sandboxes); CI installs its own browsers.
    launchOptions: process.env.PW_CHROMIUM_PATH
      ? { executablePath: process.env.PW_CHROMIUM_PATH }
      : {},
  },
  projects: [
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      // The tablet breakpoint keeps the desktop shell with a compact sidebar and the side panel
      // over the content; the features inside a tab behave as on the desktop. So only the specs
      // of the shell and its navigation run here, not every feature a second time.
      name: 'tablet',
      testMatch: /(app|guide|keyboard-nav|splits|tab-titles)\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], viewport: { width: 820, height: 1180 } },
    },
    { name: 'phone', use: { ...devices['Pixel 7'] } },
  ],
  // A production build of the mock UI: Vite's dev server compiles every module on each page
  // load, which made the suite take about half again as long. Building takes a few seconds.
  // Locally, a server already listening on the port (e.g. `pnpm dev`) is used instead.
  webServer: {
    command: `pnpm exec vite build --outDir dist-e2e --emptyOutDir --logLevel warn && pnpm exec vite preview --outDir dist-e2e --port ${String(port)} --strictPort`,
    url,
    reuseExistingServer: !process.env.CI,
    env: { VITE_MOCK_IPC: '1' },
  },
});
