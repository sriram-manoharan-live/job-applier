import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['coverage/', 'node_modules/', 'test-results/', 'playwright-report/'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // Type-aware rules: an un-awaited Playwright call is the bug the type checker won't catch.
    // Keep in step with tsconfig.json "include": files outside it cannot be type-checked.
    files: ['src/**/*.ts', 'bin/**/*.ts', 'test/**/*.ts', 'vitest.config.ts'],
    languageOptions: { parserOptions: { projectService: true } },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
    },
  },
  {
    // Page-scripts run in the browser, so browser globals are legitimate there.
    files: ['src/**/page-scripts/*.js'],
    languageOptions: { globals: { window: 'readonly', document: 'readonly' } },
  },
  {
    // The portal page's scripts run in the browser as modules.
    files: ['src/portal/public/*.ts', 'src/portal/public/*.js'],
    languageOptions: { globals: { document: 'readonly', fetch: 'readonly', location: 'readonly', navigator: 'readonly', window: 'readonly', setTimeout: 'readonly' } },
  },
  {
    // Fixture shims and the mock ATS overlay are classic browser scripts.
    files: ['test/fixtures/**/*.js', 'test/mock-ats/public/*.js'],
    languageOptions: {
      sourceType: 'script',
      globals: { window: 'readonly', document: 'readonly', fetch: 'readonly', FormData: 'readonly', URLSearchParams: 'readonly', Element: 'readonly', setTimeout: 'readonly', clearTimeout: 'readonly' },
    },
  },
);
