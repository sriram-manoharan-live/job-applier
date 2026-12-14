import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: ['test/unit/**/*.test.ts'],
          // Some unit tests spawn real git or scan every tracked file: allow for a loaded machine.
          testTimeout: 60_000,
        },
      },
      {
        test: {
          name: 'integration',
          include: ['test/integration/**/*.test.ts'],
          // One fixture server and one Chromium for the run.
          globalSetup: ['test/support/global-setup.ts'],
          testTimeout: 60_000,
          hookTimeout: 60_000,
        },
      },
      // R32: the four mock ATS flows end to end, only through `npm run e2e:mock` (the integration project
      // runs one of them for coverage). Run alongside every other browser test, they would starve them.
      ...(process.env['E2E_MOCK'] === '1' ? [{
        test: {
          name: 'e2e',
          include: ['test/e2e/**/*.e2e.test.ts'],
          testTimeout: 300_000,
          hookTimeout: 60_000,
        },
      }] : []),
    ],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts', 'src/**/*.js'],
      // Exclusions are explicit and limited to code v8 Node coverage cannot measure.
      // Type-only files need no exclusion (they report nothing). bin/apply.ts (the CLI entry
      // shim) is outside `include`; it is exercised by test/integration/bin.test.ts.
      exclude: [
        'src/**/page-scripts/**', // runs in the browser, not in Node
        // The portal page's DOM code runs only in the browser. test/integration/portal-board.test.ts and portal-ui.test.ts
        // drive it with Playwright (the first also checks with Chromium's own coverage that every function in app.ts runs).
        // Its logic (view.ts, and the profile form mapping in profile-form.js) is measured here like any other module.
        'src/portal/public/app.ts',
        'src/portal/public/!(profile-form).js',
      ],
      reporter: ['text', 'json-summary'],
      thresholds: { perFile: true, 100: true },
    },
  },
});
