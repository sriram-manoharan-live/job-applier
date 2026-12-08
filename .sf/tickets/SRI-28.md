# SRI-28 — Repo scaffold: Node 23 TS, Vitest 4, 100% per-file coverage, lint, CI

No dependencies. Blocks SRI-29, SRI-30, SRI-31, SRI-32. The repo currently holds only
README.md, CLAUDE.md, .gitignore and `.sf/`. Local toolchain: Node 23.6.1, npm 10.9.2.

## Approach

No build step. Node runs `.ts` through native type stripping, which is on by default from 23.6.
`tsc --noEmit` does the type checking. Only erasable syntax is allowed. Vitest 4 runs as two
projects, `unit` and `integration`, with v8 coverage and a per-file 100% threshold.

### Dependency pins (exact versions, lockfile committed)
| package | version | note |
|---|---|---|
| playwright | 1.65.2 | dependency |
| zod | ^4 (4.6.x) | dependency, used later |
| @napi-rs/keyring | 2.1.x | dependency, used later |
| vitest, @vitest/coverage-v8 | 4.1.12 | dev. Not 5.x: the ticket says Vitest 4 |
| typescript | 5.9.x | dev. Not 6/7: typescript-eslint 8.75 supports `<6.1`, and 7 is the Go port |
| eslint, @eslint/js, typescript-eslint | 10.x / 8.75.x | dev |
| @types/node | 24.x | dev. No 23.x types exist; 24 is the closest superset |

### Files
- `package.json`: `name`, `private`, `version: 0.1.0`, `type: module`,
  `engines.node: ">=23.6"`, `bin: { apply: "./bin/apply.ts" }`. Scripts:
  - `typecheck`: `tsc --noEmit`
  - `lint`: `eslint .`
  - `test`: `vitest run`
  - `test:unit`: `vitest run --project unit`
  - `test:integration`: `vitest run --project integration`
  - `coverage`: `vitest run --coverage`
  - `check`: `npm run typecheck && npm run lint && npm run coverage`
- `package-lock.json`, produced by `npm install` so that `npm ci` works.
- `tsconfig.json`:
  - `target`/`lib` ES2024, `module`/`moduleResolution` `nodenext`
  - `strict`, `noEmit`, `allowImportingTsExtensions`, `verbatimModuleSyntax`, `erasableSyntaxOnly`
  - `rewriteRelativeImportExtensions: false`, `noUncheckedIndexedAccess`, `skipLibCheck`, `types: ["node"]`
  - `allowJs` + `checkJs: false`, so the page-scripts `.js` files are not type checked as Node code
  - includes `src`, `bin`, `test`, `vitest.config.ts`, `eslint.config.js`
  - imports use explicit `.ts` extensions
- `vitest.config.ts`: `test.projects` holds two inline projects:
  - `unit`: `test/unit/**/*.test.ts`
  - `integration`: `test/integration/**/*.test.ts`, with a longer `testTimeout`. For now it contains one
    smoke test that spawns `node bin/apply.ts --version`, so the project is not empty. Chromium arrives later.

  Coverage settings: `provider: 'v8'`, `include: ['src/**/*.ts', 'src/**/*.js']`,
  `thresholds: { perFile: true, 100: true }`, reporters `text` and `json-summary`. The `exclude`
  list is explicit and commented:
  - `src/types.ts` (type only)
  - `src/**/page-scripts/**` (browser-side, by convention)

  `bin/` is outside `include`, which already keeps the entry shim out of coverage. List `bin/apply.ts`
  in the comment anyway so the exclusion is visible.
- `eslint.config.js`: flat config with `@eslint/js` recommended plus `typescript-eslint`
  recommended. Ignore `coverage/` and `node_modules/`. Keep it minimal, no type-aware rules, so it
  stays fast. tsc still does the type checking.
- `bin/apply.ts`: a thin shim that imports `main` from `src/cli/main.ts` and sets
  `process.exitCode = await main(process.argv.slice(2))`.
- `src/version.ts`: exports `VERSION`, read from package.json with `createRequire` or
  `import ... with { type: 'json' }` (decide during implement, whichever strips cleanly under Node 23),
  and a function `formatVersion()`.
- `src/cli/main.ts`: a minimal `main(argv)` that uses `node:util.parseArgs`.
  - `--version`: prints the version, returns 0.
  - Anything else: prints usage and returns 1.

  It is kept tiny because the CLI skeleton ticket owns the real CLI. This module is fully unit tested.
- `src/types.ts` (type only) defines:
  - `AtsName = 'workday'|'greenhouse'|'ashby'|'jobvite'`
  - `AtsTarget {ats, tenant?, boardToken?, jobId, applyUrl}`
  - `BlockedReason`, the union from the scope
  - `StepResult`, exactly the scope union, using `BlockedReason`
  - `FieldStatus {key, step, status: 'filled'|'mismatch'|'skipped', reason?}`
  - `PendingQuestion {key, label, type, options?, required}`
  - `ActionClass = 'submit'|'create-account'|'send-verification'|'sign-up'|'safe'`
  - `ActionMatcher {cls: Exclude<ActionClass,'safe'>; selector?; role?; name?: string|RegExp}`
  - `RunContext {page, target, mode: 'dry-run'|'live', appId, profile: unknown}`. The profile is
    narrowed by SRI-32; `page` uses `import type { Page } from 'playwright'`.
  - `AtsDriver`, exactly as in the scope
  - `Outcome = 'review'|'needs-input'|'blocked'|'unsupported'|'error'`
  - `ExitCode` as a const-object-free union `0|10|20|30|1`, plus a type map `OutcomeExitCode`. The
    runtime mapping belongs to the CLI ticket, and no enums are allowed.
- `src/` layout, one directory per scope component: `cli/commands`, `profile`, `resolve`, `detect`,
  `metadata`, `browser`, `fill`, `drivers/{greenhouse,ashby,jobvite,workday}`, `state`, `email`, `log`,
  `secrets`. Each holds a `.gitkeep` only. There are no placeholder `index.ts` files, because those
  would need tests or exclusions, and later tickets create the real modules.
- Tests:
  - `test/unit/version.test.ts`: `VERSION` matches package.json; `formatVersion`.
  - `test/unit/cli/main.test.ts`: `--version`, the unknown-flag path and the no-args path. Stub stdout
    and stderr.
  - `test/integration/bin.test.ts`: `execFile(process.execPath, ['bin/apply.ts','--version'])`.
    Asserts the output and exit 0.
- `.github/workflows/ci.yml`:
  - Triggers: `pull_request` and `push: branches: [main]`.
  - Steps: `actions/setup-node` (node 23.x, npm cache), `npm ci`,
    `npx playwright install --with-deps chromium`, `npm run check`.
  - `permissions: contents: read`, a concurrency group, and actions pinned to major tags.
- `README.md`: add a "Development setup" section covering Node ≥23.6, `npm ci`, the playwright
  install, the scripts table and the coverage rule. Keep the existing content.
- `CONTRIBUTING.md`:
  - The 100% per-file coverage rule and how to exclude a file: only type-only files, page-scripts and
    the bin shim.
  - Erasable-only TS: no enums, no parameter properties, no namespaces. Use `.ts` import extensions
    and `import type`.
  - The page-scripts convention: `src/**/page-scripts/*.js`, loaded as strings with
    `readFileSync(new URL(..., import.meta.url))` and passed to `page.evaluate`/`addInitScript`.
    Coverage excludes them, and their behaviour is tested through integration tests.
  - Registry conventions:
    - `src/cli/commands/<name>.ts`, one file per command
    - `src/drivers/<ats>/index.ts` default-exports an `AtsDriver`, discovered by directory scan
    - `src/drivers/<ats>/synonyms.ts`, merged at load
    - `test/fixtures/<ats>/...`, fixture routes by folder
  - Shared types live in `src/types.ts`; extend them, never fork them.
- `.gitignore`: add `test-results/`, `playwright-report/` and `*.tsbuildinfo`. Ignoring
  `~/.job-applier` belongs to SRI-31.

## Acceptance-criteria verification (to do during implement)
1. Run `npm ci && npm run check` on Node 23.6.1; it should report 100% on all four metrics.
2. Add an untested `if` to `src/version.ts` and confirm `npm run coverage` fails and names that file,
   then revert. Record the result in the stage note.
3. Add `enum X {A}` to a src file and confirm `npm run typecheck` fails with TS1294 (erasableSyntaxOnly),
   then revert.
4. Run `node bin/apply.ts --version` and confirm it prints `0.1.0` with no build step and no
   experimental warning (Node ≥23.6 has none for stripping).
5. Confirm `ci.yml` runs typecheck, lint and coverage through `npm run check`.
6. Confirm `src/types.ts` exists and `tsc --noEmit` passes.
7. Confirm CONTRIBUTING.md has the page-scripts and registry sections.

## Risks
- **Vitest 4 `engines` is `^20 || ^22 || >=24`, which excludes Node 23.** `npm ci` only warns, because
  engine-strict is off. Vite 7 accepts it, and Vitest should run fine in practice. Mitigation: verify
  locally on 23.6.1 and in CI. If the warning shows up, mention it in the README. Do not set
  `engine-strict`. Node 23 is EOL; moving to 24 would be a follow-up ticket, not this one.
- **TypeScript version.** TS 6/7 are out, but typescript-eslint 8.75 caps at `<6.1`, so pin TS 5.9.x.
  It supports `erasableSyntaxOnly` (added in 5.8).
- **JSON import of package.json.** Node 23 supports `with { type: 'json' }`, but tsc needs
  `resolveJsonModule`. Fallback: `createRequire`.
- **The v8 provider and `.js` page-scripts.** Coverage `include` must not catch test fixtures. Keep
  `include` scoped to `src/`.
- **Playwright browser install in CI** is slow. Cache it later if needed; no tests use it yet.
- **`@napi-rs/keyring`** ships prebuilt binaries per platform (macOS and the linux CI runner). If
  `npm ci` breaks on Ubuntu, investigate during implement.
