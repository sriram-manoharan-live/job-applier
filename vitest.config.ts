import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: ['test/unit/**/*.test.ts'],
        },
      },
      {
        test: {
          name: 'integration',
          include: ['test/integration/**/*.test.ts'],
          testTimeout: 60_000,
          hookTimeout: 60_000,
        },
      },
    ],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts', 'src/**/*.js'],
      // Exclusions are explicit and limited to files v8 Node coverage cannot meaningfully measure.
      // bin/apply.ts (the CLI entry shim) is outside `include` already; it is exercised by
      // test/integration/bin.test.ts.
      exclude: [
        'src/types.ts', // type-only
        'src/**/page-scripts/**', // runs in the browser, not in Node
      ],
      reporter: ['text', 'json-summary'],
      thresholds: { perFile: true, 100: true },
    },
  },
});
