# Contributing

## Rules that CI enforces

- `npm run check` runs `typecheck`, `lint` and `coverage`. It must pass.
- Coverage is **100% lines, branches, functions and statements per file**. There is no global average to hide behind.
- TypeScript is **erasable syntax only** (`erasableSyntaxOnly`). Node runs `.ts` directly through type stripping, so there is no build step. Do not use `enum`, `namespace` or constructor parameter properties. Use string-literal unions and plain objects.
- Import with explicit `.ts` extensions and use `import type` for types (`verbatimModuleSyntax`).
- Shared contracts live in `src/types.ts` (type-only). Extend them; do not redefine them elsewhere.

## Repo hygiene (PII and secrets)

- Run `npm run hooks:install` once. The pre-commit hook runs `bin/pii-scan.ts --staged` and, if installed, `gitleaks`.
- `test/unit/pii-scan.test.ts` scans `test/fixtures/**` and every tracked text file. A hit names `file:line` and the pattern, never the value. Fixtures use RFC 2606 domains (`example.com`, `.test`, ...) and 555-0100..0199 numbers.
- Tests that need PII-like strings build them at runtime (`'jane' + '@' + 'gmail.com'`) so the scan does not flag the repo itself.
- A genuine false positive goes in `.pii-allowlist` as `<path-glob>[:<line>]:<pattern>`. Never allowlist by value.
- The scanner is `src/hygiene/pii.ts`; reuse it rather than writing another.

## Coverage exclusions

Exclusions are listed explicitly in `vitest.config.ts`. Only these are allowed:

- browser-side page-scripts (see below)
- the CLI entry shims `bin/apply.ts` and `bin/pii-scan.ts` (outside `src/`; covered by integration tests)

Type-only files such as `src/types.ts` need no exclusion: they report nothing. Runtime code added to them is measured like any other code.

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
| ATS drivers | `src/drivers/<ats>/index.ts` default-exports an `AtsDriver`. Drivers are discovered by scanning `src/drivers/`; there is no central list to edit. New drivers start from `apply new-driver <name>`: an `AtsSpec` in `spec.ts` and `defineDriver(spec, hooks)` from `src/drivers/kit/` |
| Synonyms | `src/drivers/<ats>/synonyms.ts` per driver, merged with the shared synonyms at load |
| Fixtures | Saved, sanitized HTML under `test/fixtures/<ats>/...`, served by the fixture server using the folder path as the route |

Fixtures must contain no personal data. Profiles, resumes and screenshots of filled forms live under `~/.job-applier`, never in the repo.

## Dependencies and warnings

- The repo's `.npmrc` sets `legacy-peer-deps=true`: without it npm's resolver crashes on Vitest 4's peer set. Use `npm ci` for a clean install; `npm install <pkg>` works with the setting.
- `bin/apply.ts` runs with `--disable-warning=ExperimentalWarning` in its shebang, which hides every experimental warning, not only the type-stripping one. Run `node bin/apply.ts` directly when you need to see them.
- `@types/node` is 24.x (no 23.x types exist) while the runtime is Node 23. Check that a `node:` API exists in Node 23 before using it.
- Lint is type-aware for `.ts` files (`no-floating-promises`, `no-misused-promises`): await every Playwright call or mark it `void`.

## Tests

- `test/unit/**`: fast, no browser. Mirrors the `src/` layout.
- `test/integration/**`: may launch Chromium against local fixtures. Never hits live sites. Run `npx playwright install chromium` once first: the integration project launches Chromium in its global setup. The run shares one headless Chromium (`HEADED=1` to watch) and a fixture server (`test/support/`): use `useFixtureBrowser()` for `openFixture()` (a fixture page) or `newPage()` (a blank page to hook before navigating), and `useFixtureServer()` for a per-file server with redirects, injected responses and upload checks (its hooks are reset after each test); pass it as `useFixtureBrowser(server)` so pages load from it.
- `npm test` runs both; `npm run test:unit` and `npm run test:integration` run one each.
