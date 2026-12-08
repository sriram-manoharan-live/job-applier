import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['coverage/', 'node_modules/'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // Page-scripts run in the browser, so browser globals are legitimate there.
    files: ['src/**/page-scripts/*.js'],
    languageOptions: { globals: { window: 'readonly', document: 'readonly' } },
  },
);
