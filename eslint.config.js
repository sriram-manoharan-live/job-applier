import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['coverage/', 'node_modules/'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // Type-aware rules: an un-awaited Playwright call is the bug the type checker won't catch.
    files: ['**/*.ts'],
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
);
