import { defineConfig } from '@playwright/test';
import { HUB_URL, PORT_OFFSET, REPO_ROOT, WEB_URL } from './src/env';
import { PERF_TARGET, PERF_URL } from './src/perf/env';

/**
 * PERF-1 performance harness (`pnpm test:perf`). Deliberately separate from `playwright.config.ts`:
 * the visual suite only picks up `*.spec.ts`, this one only `*.perf.ts`, so a normal CI run or
 * `pnpm test:visual` never starts it. It runs by hand or through the manually dispatched workflow.
 *
 * Numbers are only comparable on the same machine, so each run writes the machine into its result.
 * One worker, no retries: a slow run must show up, not be hidden.
 */
export default defineConfig({
  testDir: './src/perf',
  testMatch: '**/*.perf.ts',
  globalSetup: './src/perf/global-setup.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  // Opening a 10,000-item board three times, scrolling it and switching views takes minutes.
  timeout: 600_000,
  reporter: [['list']],
  outputDir: './test-results-perf',
  use: {
    baseURL: PERF_URL,
    // Persistent Firestore cache and a real clock, like the app in a browser (the visual suite
    // freezes time and uses the memory cache).
    serviceWorkers: 'block',
    // A missing control must fail its step in seconds, not hang until the test timeout.
    actionTimeout: 20_000,
    navigationTimeout: 60_000,
  },
  projects: [{ name: 'perf', use: { browserName: 'chromium' } }],
  webServer: [
    {
      command:
        'pnpm --filter @atrium/functions build && node scripts/emulators.mjs --only auth,firestore,functions',
      cwd: REPO_ROOT,
      env: { ATRIUM_EPHEMERAL_EMULATORS: '1' },
      url: HUB_URL,
      timeout: 180_000,
      reuseExistingServer: false,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
      stdout: 'pipe',
      stderr: 'pipe',
      name: `emulators (offset ${PORT_OFFSET})`,
    },
    // The dev server is only used for the one-time sign-in in the global setup.
    {
      command: 'node scripts/web-dev.mjs',
      cwd: REPO_ROOT,
      url: WEB_URL,
      timeout: 120_000,
      reuseExistingServer: false,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5_000 },
      stdout: 'pipe',
      name: 'web (sign-in only)',
    },
    ...(PERF_TARGET === 'build'
      ? [
          {
            command: 'node scripts/perf/serve-build.mjs',
            cwd: REPO_ROOT,
            url: PERF_URL,
            timeout: 600_000,
            reuseExistingServer: false,
            gracefulShutdown: { signal: 'SIGTERM' as const, timeout: 5_000 },
            stdout: 'pipe' as const,
            name: 'web (production bundle)',
          },
        ]
      : []),
  ],
});
