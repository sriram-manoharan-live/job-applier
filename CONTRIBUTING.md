# Contributing

## Rules that CI enforces

- `npm run check` runs `typecheck`, `lint` and `coverage`. It must pass.
- Coverage is **100% lines, branches, functions and statements per file**. There is no global average to hide behind.
- TypeScript is **erasable syntax only** (`erasableSyntaxOnly`). Node runs `.ts` directly through type stripping, so there is no build step. Do not use `enum`, `namespace` or constructor parameter properties. Use string-literal unions and plain objects.
- Import with explicit `.ts` extensions and use `import type` for types (`verbatimModuleSyntax`).
- Shared contracts live in `src/types.ts` (type-only). Extend them; do not redefine them elsewhere.

## Coverage exclusions

Exclusions are listed explicitly in `vitest.config.ts`. Only these are allowed:

- type-only files (`src/types.ts`)
- browser-side page-scripts (see below)
- the CLI entry shim `bin/apply.ts` (outside `src/`; covered by an integration test)

Do not add an exclusion to avoid writing a test.

## Page-scripts: code that runs in the browser

Functions executed inside the page (`page.evaluate`, `$eval`, init scripts) cannot be measured by v8 Node coverage. Keep them out of Node-side modules:

- Put each one in `src/**/page-scripts/<name>.js` (plain JavaScript).
- Load it as a string from Node (`readFileSync(new URL('./page-scripts/<name>.js', import.meta.url), 'utf8')`) and pass it to Playwright.
- `src/**/page-scripts/**` is excluded from coverage. Test the behaviour through integration tests against fixtures.
- Everything else in `src/` is Node-side and stays at 100%.

## Registry conventions (so parallel work does not collide)

| What | Convention |
|---|---|
| CLI commands | One file per command: `src/cli/commands/<name>.ts` |
| ATS drivers | `src/drivers/<ats>/index.ts` default-exports an `AtsDriver`. Drivers are discovered by scanning `src/drivers/`; there is no central list to edit |
| Synonyms | `src/drivers/<ats>/synonyms.ts` per driver, merged with the shared synonyms at load |
| Fixtures | Saved, sanitized HTML under `test/fixtures/<ats>/...`, served by the fixture server using the folder path as the route |

Fixtures must contain no personal data. Profiles, resumes and screenshots of filled forms live under `~/.job-applier`, never in the repo.

## Tests

- `test/unit/**`: fast, no browser. Mirrors the `src/` layout.
- `test/integration/**`: may launch Chromium against local fixtures. Never hits live sites.
- `npm test` runs both; `npm run test:unit` and `npm run test:integration` run one each.
