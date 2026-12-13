# SRI-71 — Local portal server: loopback-only, session token, CSRF, CSP, JSON API over tracker and profile

Adds R37 (scope addendum), keeping R24 (no PII in logs) and R25 (0700/0600). Builds on merged SRI-68 (`Tracker`:
`list/get/mark` with `source: 'portal'`, prefix lookup), SRI-32 (`parseProfile`, `ProfileSchema`, `saveAnswer`,
`normalizeQuestionKey`), SRI-29 (`startHome`, `writeFileAtomic`, `readPrivateFile`, `ApplicationStore.paths()`),
SRI-47 (`apply resume`, `checkAnswer`/`readAnswersFile`). SRI-72 (board UI) and SRI-73 (profile editor, live
resume status) build on this, so the server ships only a minimal placeholder page and a stable JSON API.

## Decisions (made without asking)

- **Binding**: `server.listen({ host: '127.0.0.1', port: 0 })`; after listening, assert `address()` is
  `127.0.0.1` (else close and throw). The only accepted origin is `http://127.0.0.1:<port>` — `localhost` is
  not accepted (it can resolve elsewhere); the printed URL uses `127.0.0.1`.
- **Session**: `randomBytes(32)` launch token, base64url, in the printed URL as `/?token=…`. `GET /` with the
  token: timing-safe compare, **single use** (the launch token is discarded after the first exchange), sets
  `ja_portal=<separate random 256-bit session id>; HttpOnly; SameSite=Strict; Path=/` (no `Secure`: plain http
  on loopback) and `303` to `/` so the token leaves the address bar/history. A second exchange or a wrong token
  → 401. No cookie → 401 on every route (including static assets and `/`).
- **CSRF**: a per-session random token, returned by `GET /api/session` (cookie-authenticated, `{ csrf, mode,
  dryRun }`). Every non-GET/HEAD request needs `X-CSRF-Token` equal to it (timing-safe) **and**
  `Content-Type: application/json`; else 403 / 415. Methods other than GET/HEAD/POST/PUT → 405.
- **Host/Origin (DNS rebinding)**: `Host` must equal `127.0.0.1:<port>` exactly, else 421/403 before anything
  else runs. `Origin`, when present, must equal the loopback origin; it is **required** on mutating requests.
  `Sec-Fetch-Site: cross-site` is refused. Check order: host → origin → session → CSRF → route.
- **Headers on every response**: `Content-Security-Policy: default-src 'none'; script-src 'self'; style-src
  'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
  `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`,
  `Cache-Control: no-store`, `Cross-Origin-Opener-Policy` and `Cross-Origin-Resource-Policy: same-origin`.
- **Static assets**: a fixed allowlist map (`/` → `index.html`, `/app.js`, `/app.css`) read from
  `src/portal/public/` relative to the module; no path from the URL ever reaches the filesystem. The page is a
  minimal placeholder (session check + application count) — the board is SRI-72. No external URLs (a test
  greps the assets for `http`/`//` origins).
- **JSON API** (bodies ≤ 1 MiB, invalid JSON → 400; errors are `{ error }` with fixed messages that never echo
  values; ids accept the full 64-hex id or the tracker's unambiguous prefix):
  - `GET /api/applications[?status=]` → tracker list (events omitted, like `apply list --json`); bad status 400.
  - `GET /api/applications/:id` → tracker entry with timeline + from stored state (if any): `currentStep`,
    `pendingQuestions`, `lastResult`, `finished`, and `screenshots: [{ n, step }]`. Unknown id 404.
  - `POST /api/applications/:id/status` `{ status, note? }` → `tracker.mark(id, status, { note, source:
    'portal' })`; invalid status/transition 400 (lifecycle message), unknown 404.
  - `GET /api/profile` → the parsed profile file; `PUT /api/profile` → validated with `parseProfile` (same
    schema as CLI; issues returned as `{ path, message }` only, no values), written with `writeFileAtomic`
    (0600) to the realpath of the profile, like `saveAnswer`.
  - `GET /api/answers` → `profile.answers ?? {}`; `PUT /api/answers` `{ answers }` replaces the bank: keys
    normalized with `normalizeQuestionKey`, values checked by `AnswerValueSchema`, whole profile re-validated,
    atomic write.
  - `POST /api/applications/:id/answers` `{ answers: { key: value } }` → validated against that app's
    `pendingQuestions` with the shared checker (extract `checkAnswers(data, questions)` from
    `readAnswersFile` in `src/engine/answers.ts` so the CLI file path and the portal use one rule), then
    `saveAnswer` for each. 400 on any invalid answer (nothing saved), 409 if none pending.
  - `POST /api/applications/:id/resume` → starts `apply resume <appId> --json` (same `--profile`, `--live` only
    if the portal itself runs live, `--headless` passthrough) as a **background child process** via an injectable
    `JobRunner` (`spawn(process.execPath, [bin/apply.ts, …], { stdio: ['ignore', 'pipe', 'ignore'] })`). One
    job at a time (409 while one runs); 409 if the app still has unanswered required questions or is finished.
    Returns `202 { job: { appId, state: 'running' } }`. The child itself takes the application lock and records
    the tracker outcome; live job status UI is SRI-73 (`GET /api/jobs/current` is added here as a tiny read of
    the runner's state so the endpoint is testable: `{ appId, state: running|done|failed, status? }` from the
    child's JSON result — status only, never output text).
  - `GET /api/applications/:id/screenshots/:n` → `n` must match `^\d{1,3}$`; the file is chosen by listing
    `<app>/screenshots/` and matching `^NN-[a-z\d_-]+\.png$` with that sequence (the URL never forms a path).
    The app id is resolved to the full 64-hex id via the tracker and validated by `appIdSchema` before
    `ApplicationStore.paths()`. Before reading: `lstat` the app dir and screenshots dir are real directories
    (not symlinks); the file is opened with `O_RDONLY | O_NOFOLLOW`, `fstat` must be a regular file, and its
    `realpath` must sit directly inside the screenshots dir's realpath. Served as `image/png`. Any failure → 404
    (no detail). Encoded `..`, `%2f`, backslashes, NUL, absolute paths in either segment → 400/404 by the router
    (segments are decoded once and must match their regex).
- **Logging (R24)**: one line per request through `createLogger` (redacting logger) to stderr:
  `{ step: 'portal', msg: '<METHOD> <route pattern> <status>' }` — the route *pattern*
  (`/api/applications/:id`), never the raw path, query, token, cookie or body. Unknown routes log as `unmatched`.
- **CLI**: `apply portal [--no-open] [--headless]` (`src/cli/commands/portal.ts`, injectable `start`/`open`).
  Prints the URL to stderr (the progress channel), opens it with `open` (darwin) / `xdg-open` (linux) via
  `execFile` with the URL as a single argument, and returns an outcome whose `hold` resolves on SIGINT/SIGTERM/
  SIGHUP after `server.close()` (same `signals` as `engine/hold.ts`). Registered in `commands/index.ts` and
  `main.ts` (`COMMANDS`, `no-open` option valid only with `portal`, USAGE line).
- **Coverage**: `src/portal/public/**` runs in the browser, so it joins `page-scripts` in the coverage
  `exclude` list (same rationale, commented). Everything in `src/portal/*.ts` is at 100% per file.

## Files

- `src/portal/server.ts` — `startPortal({ home, profilePath, mode, now?, runner?, logger? })` → `{ url, port,
  close() }`; request pipeline (security headers, host/origin, session, CSRF, dispatch, error → JSON 500
  without detail, request log).
- `src/portal/auth.ts` — token/session/CSRF generation, `safeEqual`, cookie parse/serialize, `checkHost`,
  `checkOrigin`.
- `src/portal/router.ts` — tiny method + pattern table returning `{ handler, pattern, params }`.
- `src/portal/http.ts` — `readJson(req, limit)`, `sendJson`, `sendError`, `HttpError`.
- `src/portal/api.ts` — the route handlers above over `Tracker`, `ApplicationStore`, profile helpers.
- `src/portal/screenshots.ts` — `listScreenshots(dir)`, `openScreenshot(dir, n)` with the checks above.
- `src/portal/jobs.ts` — `JobRunner` (one job, spawn + JSON result parse).
- `src/portal/static.ts` + `src/portal/public/{index.html,app.js,app.css}`.
- `src/portal/index.ts` — exports.
- `src/engine/answers.ts` — extract `checkAnswers`; `readAnswersFile` uses it (behaviour unchanged).
- `src/cli/commands/portal.ts`, `src/cli/commands/index.ts`, `src/cli/main.ts`, `vitest.config.ts`.

## Tests (100% per-file coverage enforced)

- `test/unit/portal/auth.test.ts` — token length/entropy shape, single-use exchange, wrong token, cookie flags
  (HttpOnly, SameSite=Strict, Path), safeEqual length mismatch, host/origin matrix (foreign host, `localhost`,
  port mismatch, missing Origin on POST, foreign Origin on GET, `null` origin, cross-site fetch metadata).
- `test/unit/portal/server.test.ts` — over a real server on an ephemeral port with `node:http` requests (so Host
  can be forged): no cookie → 401 everywhere, bad/missing CSRF → 403, wrong content type → 415, 405, oversize
  body → 413, invalid JSON → 400, CSP and security headers on every response (incl. errors), handler crash →
  500 with generic body, request log lines contain only method/pattern/status (seed the dummy profile values and
  the token and assert none appear), loopback address assertion.
- `test/unit/portal/api.test.ts` — every route: happy path + each error (unknown id, ambiguous prefix, bad
  status, invalid transition, note too long, profile schema errors without values, answers normalization,
  pending-answer validation with nothing saved on error, resume 202/409 busy/409 unanswered/finished, jobs
  current), file mode 0600 after PUTs.
- `test/unit/portal/screenshots.test.ts` — listing/ordering, `..`, `%2e%2e`, `%2f`, backslash, NUL, absolute,
  non-numeric `n`, symlinked file, symlinked screenshots dir, symlinked app dir, missing dir, non-png entries.
- `test/unit/portal/jobs.test.ts` — runner with a fake spawn: success/failure/non-JSON output, busy refusal.
- `test/unit/portal/static.test.ts` — allowlisted assets, content types, assets contain no external origins.
- `test/unit/engine/answers.test.ts` (extend) — `checkAnswers` direct cases.
- `test/unit/cli/portal.test.ts` + `main.test.ts` additions — prints URL, open invoked with the URL (and not
  with `--no-open`), hold closes the server on signal, `--no-open` rejected on other commands.
- `test/integration/portal.test.ts` — `startHome` on a temp home with the dummy profile and a seeded application
  (state + screenshots + tracker): token exchange → cookie → `/api/session` → every API route over HTTP,
  status change persisted in tracker.json with `source: 'portal'`, screenshot bytes match, traversal attempts
  refused, rebinding (`Host: evil.example`) refused, resume via a fake runner script (no browser, no real ATS),
  and `apply portal --no-open` spawned through `bin/apply.ts` prints a loopback URL and exits on SIGTERM.

## Risks

- **Coverage on browser JS**: excluding `src/portal/public/**` is the honest fix; SRI-72 adds Playwright tests
  for the UI. Kept tiny here.
- **Resume child process**: spawning the CLI keeps the engine (Playwright) out of the server process and reuses
  the application lock; tests inject the runner, and the integration test uses a stub script, never a browser.
- **Profile PUT and a concurrent CLI run**: writes are atomic; a run in progress keeps its loaded profile and the
  fingerprint mechanism already flags changes on resume. Flagging open apps is SRI-73.
- **Printed URL contains the launch token**: it is single use and printed only to the local terminal (stderr),
  never logged to `steps.log`.
- `node` `fetch` forbids setting `Host`, so tests use `node:http` for forged-header cases.
