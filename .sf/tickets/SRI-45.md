# SRI-45 — Pipeline engine: driver registry, step loop, outcomes, review and session keep-alive

Builds on merged SRI-33 (CLI, `CommandOutcome`, exit-code map, result redaction), SRI-39 (`ApplicationStore`,
`acquireApplicationLock`), SRI-40 (`launchBrowser`, `createActionGuard`/`GuardStop`, `detectChallenge`,
`captureScreenshot`), SRI-43 (`detect`), SRI-41 (`getJobHints`) and SRI-42 (`resolve`). Reuse the shared contracts in
`src/types.ts` (`AtsDriver`, `StepResult`, `RunContext`); do not fork them.

## Approach and files

- **`src/drivers/registry.ts`** — `loadDrivers(dir = src/drivers)`: `readdir` the directory, and for each subdirectory
  holding an `index.ts` dynamically `import()` it and take its default export. Validate the shape (`ats`, `matches`,
  `confirm`, `steps`, `dangerousActions`, `verificationSenders`) and that its `ats` equals the directory name; reject
  duplicates. Directories with only `.gitkeep` are skipped, so today's registry is empty and real drivers drop in with no
  central list. Returns `Map<AtsName, AtsDriver>`. The directory is a parameter so tests point it at
  `test/fixtures/fake-driver/`.
- **`src/engine/run.ts`** — `run(input, options, deps)` where `input` is a URL or a stored appId and `deps` are injectable
  (`resolve`, `getJobHints`, `loadDrivers`, `acquireLock`, `launch`, `detect`, `store`, `now`, `sessionId`). Flow:
  1. Resolve (skip for an appId: load state and reuse its target). `blocked:needs-employer-link` → outcome blocked (20)
     with the message "LinkedIn did not expose the employer's application link. Rerun with the employer's application
     URL: apply <employer-url>". Other blocked → 20; `unsupported` → 30.
  2. Hints (optional; `getJobHints` already never throws). `open: false` → stop **before** the lock/browser with outcome
     `unsupported` (30), step `metadata`, message "This job is closed (the ATS reports it no longer accepts
     applications)". `unknown` / `true` continue. Decision: there is no `job-closed` `BlockedReason`, and a closed job is
     not a login/CAPTCHA block, so 30 is the closest existing contract; noted in the PR.
  3. Acquire the host lock (`acquireApplicationLock(host, mode)` — it also takes the global live lock in live mode).
     `ApplicationLockBusy` → error (1) with a "another run holds this host" message.
  4. Create or load state (`ApplicationStore.create`, first step `start`), record `session {id, pid, startedAt,
     reviewReachedAt: null}`, open `stepLogger` (steps.log) with every profile string leaf as sensitive.
  5. `launchBrowser({ headless })`, `page.goto(applyUrl)`, `detectChallenge` → blocked 20. `detect(page, {expected})`:
     detected → driver from registry (none registered for that ATS → 30); mismatch/unsupported → 30 with its detail.
     `driver.confirm(frame page)` false → 30.
  6. Step loop over `driver.steps(ctx)`; the guard is built from `driver.dangerousActions` and handed to the driver via
     `RunContext` (add an optional `guard` field to `RunContext`). After each `StepResult`: numbered screenshot
     (`captureScreenshot`, sequence counter), save state, log (`step`, `status`). `filled` → `completeStep` and
     `detectChallenge` (→ blocked); `needs-input` → state `pendingQuestions`, outcome 10 (answer flow is SRI-47);
     `blocked` → 20; `review` → review handling. A thrown `GuardStop` → review handling at the current step. Any other
     throw → error (1), step name kept, message redacted. The iterator ending without `review` → error.
  7. Review (R16): full-page screenshot `NN-review.png`, `lastResult = review`, `session.reviewReachedAt = now`, and a
     field summary of `label ?? key` + status only (never values) written to stderr.
  8. Keep-alive: the outcome carries `hold?: Promise<void>`. Headed (default) → resolves when the browser context closes
     or on SIGINT/SIGTERM; headless → no hold, close immediately. The lock and browser are released in `finally` after
     the hold (lock is held for the whole review session per SRI-39).
- **`src/state/schema.ts` / `store.ts`** — add optional `session: { id (uuid), pid (int), startedAt, reviewReachedAt
  (nullable) }` to the state schema and accept it in `update`. Add optional `label` to `FieldStatus` (type + schema)
  so the summary can show page labels; label is page text, never a profile value.
- **CLI** — `src/cli/commands/{apply,resolve,detect,fill,review}.ts` become thin wrappers over `run` with
  `until: 'resolve' | 'detect' | 'fill' | 'review'` (`apply` = review). Stage commands stop after their stage with
  status `review` and `step` = the stage (the only success outcome in the SRI-33 contract); `fill` stops at the driver's
  review result without the full-page review/keep-alive. Each exports a `create…Command(deps)` factory for tests.
  `src/cli/main.ts`: pass the loaded profile and sensitive values into `CommandContext`, add `--headless`, write the JSON
  result **then** await `outcome.hold`, then return the exit code.

## Tests

- `test/fixtures/fake-driver/{review,blocked,unsupported,error,needs-input,guard}/index.ts` — fake drivers (ats
  `greenhouse`) that fill the generic form fixture (`/generic/form.html`) through the guard over two steps, then yield
  review / blocked / throw / hit a guarded Submit.
- `test/integration/engine.test.ts` (headless Chromium, temp `JOB_APPLIER_HOME`, fixture server; resolve/detect/lock
  injected because the resolver refuses loopback URLs and the real lock lives in `~/.job-applier`):
  - `main(['<fixture-url>', '--headless', '--json'])` → exit 0, JSON `status: review`; `state.json` (completed steps,
    fields, lastResult, session with pid/id/reviewReachedAt), `screenshots/01-…png … NN-review.png`, `steps.log`.
  - blocked → 20 with `blocked.reason`, unsupported (no driver / detect mismatch) → 30, throwing driver → 1, each with the
    documented JSON shape; GuardStop → review 0; needs-input → 10.
  - resolver `needs-employer-link` → 20 and the ask-for-employer-URL message on stderr; hints `open:false` → 30 and the
    launcher/lock spies never called; `open:'unknown'` proceeds.
  - Keep-alive: `keepAlive` forced on with headless Chromium; assert `main()` has printed the JSON yet is still pending,
    state already records `session.pid === process.pid` and `reviewReachedAt`; closing the context resolves it and
    releases the lock. Headless default resolves immediately.
  - Redaction: a profile with distinctive values; assert none appear in stdout, stderr (field summary has labels and
    statuses only), `steps.log` or `state.json`.
- Unit: `registry.test.ts` (temp driver dirs: empty/`.gitkeep`, valid, bad shape, ats/dir mismatch, duplicate),
  `run.test.ts` for branches hard to reach in Chromium (lock busy, SIGINT hold, iterator ends without review, cleanup
  failures), CLI wrapper tests for each stage command and `--headless`/hold handling in `main`. State schema tests for
  the `session` field.
- `npm run check` (typecheck, lint, 100% per-file coverage); browser-boundary static test still passes (engine never calls
  raw page actions — only `goto` and screenshots, which are not on the prohibited list; verify).

## Risks

- **Headed keep-alive in CI**: no display. Keep-alive is tested via an explicit `keepAlive` option on headless Chromium;
  the headed default only selects it.
- **Signal handlers leaking** between tests/runs: register once per hold and remove in `finally`.
- **Real home side effects**: `acquireApplicationLock` writes to `~/.job-applier/locks`; tests inject the lock.
- **Contract gaps**: `open:false` mapped to 30 and stage subcommands report status `review` at their stage — both
  documented in the PR rather than widening the SRI-33 contract.
- **Dynamic import of `src/drivers`** must work under Node type stripping from both `bin/apply.ts` and Vitest; resolve
  the directory from `import.meta.url`.
