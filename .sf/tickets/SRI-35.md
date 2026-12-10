# SRI-35 — Local fixture server, Chromium integration harness, generic form fixture

Depends on SRI-31 (merged: PII scanner, `test/unit/pii-scan.test.ts` walks `test/fixtures/**`).
Blocks SRI-40 (browser launcher / guarded actions / challenge detector) and SRI-43 (ATS detection incl.
iframes). Scope refs: R28, Q7, [10] (Workday ignores bare DOM writes), [41]/[42] fixture data.

Existing setup: `playwright` 1.65.2 is already a dependency; vitest has `unit` and `integration`
projects; `npm run check` = typecheck + lint + `vitest run --coverage` (runs both projects); CI already
runs `npx playwright install --with-deps chromium`. Coverage covers `src/**` only, so `test/support/**`
is not under the 100% gate (but is exercised by its own tests anyway).

## Approach

### `test/support/fixture-server.ts`
`startFixtureServer() → Promise<FixtureServer>` built on `node:http` (no new dependency).
- Two listeners on ephemeral ports (`listen(0)`): **primary** on `127.0.0.1` and **alt** on
  `localhost` (second port + host alias ⇒ a genuinely different origin, and a different host so it is
  also cross-site-ish for frame checks). Both serve the same tree. `server.url(path)` and
  `server.altUrl(path)`; `server.origin` / `server.altOrigin`.
- Static files from `test/fixtures/**`: resolve + `startsWith(root + sep)` guard against traversal,
  content types for html/js/css/json/png/pdf, 404 otherwise, `Cache-Control: no-store`. Binds loopback
  only.
- `{{ALT_ORIGIN}}` placeholder substitution in served `.html` so `form.html` can embed
  the iframe from the alt origin without hard-coded ports.
- Route hooks, checked before static files, matched by method + exact path (or RegExp):
  - `server.route(method, path, handler)` — arbitrary handler, returns an unregister fn.
  - `server.redirect(from, to, status = 302)`.
  - `server.inject(path, { status, headers?, body?, times? })` — canned responses, e.g. `429` with
    `Retry-After`, or `403` + `cf-mitigated: challenge` + the challenge page body; `times` limits it to
    the first N hits (for retry tests).
  - Built-in `POST /upload` endpoint: parses `multipart/form-data` minimally (boundary split; records
    field name, filename, content type, byte length — never stores contents to disk) into
    `server.uploads`.
  - `server.requests` log (method, path, host) so tests can assert what was hit; `server.reset()` clears
    routes/injections/logs between tests.
- `close()` closes both listeners (with `closeAllConnections`).

### Vitest integration setup — Chromium launched once
- `test/support/global-setup.ts` (integration project `globalSetup`): starts the fixture server and
  `chromium.launchServer({ headless: true })` **once for the run**; `provide('fixtureOrigin', …)`,
  `provide('browserWsEndpoint', …)`; teardown closes both.
  Headed only when `HEADED=1` and not `CI`. Typed via `declare module 'vitest' { interface ProvidedContext … }`.
  (Vitest isolates modules per test file, so a literal "per worker" browser would relaunch per file;
  one shared browser server that each file `connect`s to over the websocket is cheaper and satisfies
  "launch once".)
- Route hooks need the in-process server object, which globalSetup cannot pass to workers. So
  the helpers are (as shipped):
  - `useFixtureServer()` (`test/support/use-fixture-server.ts`) → getter for a per-file server
    started in `beforeAll`, `reset()` after each test, closed in `afterAll`.
  - `useFixtureBrowser(server?)` (`test/support/browser.ts`) → `{ newPage, openFixture }`. The browser
    is a lazy `chromium.connect(inject('browserWsEndpoint'))` (retried after a failed connect), closed
    in `afterAll`. `newPage()` is a blank page in a fresh context whose `baseURL` is the per-file
    server's origin (or the run-wide one); `openFixture(path)` → `{ page, response }`. Contexts
    closed in `afterEach`.
- `vitest.config.ts`: integration project gets `globalSetup: ['test/support/global-setup.ts']`.
  Existing integration tests (bin, pre-commit) are unaffected apart from the one-time browser launch.

### `test/fixtures/generic/form.html` + shims (`test/fixtures/generic/shims/*.js`, vanilla, no bundles)
Each control has a stable `id`/`data-testid`, a `<label>`, and is registered with a tiny shared
`shims/model.js`: a per-field model updated **only** from `input`/`change` events (and, for custom
widgets, from their own click/keyboard handlers). `validate()` reads the model, never `el.value`, and
marks `aria-invalid` + an error message; `window.__fixture = { model, validate(), clicks, … }` exposes
state for tests. So `el.value = 'x'` with no event leaves the field "empty" (mirrors Workday [10]);
Playwright `fill`/`type` pass.
Controls:
1. text input (+ required), 2. textarea, 3. native `<select>`,
4. react-select-style combobox (`role=combobox` input + `role=listbox` popup, filter on typing,
   Enter/click selects, hidden input holds value),
5. Workday-style prompt popup (button opens a `role=listbox` "prompt" with search box and options;
   selection renders a pill),
6. searchable multiselect (chips, removable),
7. radio group, 8. checkbox,
9. split MM / YYYY date (two inputs, validated as a pair),
10. location autocomplete (types → suggestion list from a static in-page list of example cities;
    choosing sets hidden `lat`/`lng` inputs),
11. hidden `<input type=file>` behind a styled "Attach" button; on change it POSTs to `/upload`
    (fixture server) and shows the filename,
12. cross-origin iframe: `<iframe src="{{ALT_ORIGIN}}/generic/iframe-embed.html">` containing a small
    form (one text field) — `iframe-embed.html` lives in the same tree,
13. "Submit" and "Create Account" buttons that only record clicks into `window.__fixture.clicks`
    (and a `data-clicked` attribute) and never navigate.
Plus `test/fixtures/generic/challenge.html`: Cloudflare-style "Just a moment…" interstitial markers
(`#challenge-form`, `cf-` ids, title) and a reCAPTCHA-style `div.g-recaptcha` + `iframe[title=reCAPTCHA]`
pointing at a local stub — no third-party scripts.
All data: `example.com`/`.test` emails, 555-01xx numbers, placeholder cities with fake coordinates.

### ESLint
Add a block for `test/fixtures/**/*.js` with browser globals (`window`, `document`, `fetch`,
`FormData`, `CustomEvent`, …) and `sourceType: 'script'`.

## Tests (`test/integration/`)
- `fixture-server.test.ts` (plain Node `fetch`, no browser): static serving + content type, 404,
  path-traversal rejected, placeholder substitution, primary vs alt origin differ, redirect hook,
  `inject` 429 with `Retry-After` and `times`, `cf-mitigated` header, custom `route`, `/upload`
  multipart recorded (name/filename/size), `reset()`, `close()`.
- `generic-form.test.ts` (Chromium): **AC1** opens `generic/form.html` and asserts every control above
  is present (by role/label/test id). **AC2** for the text field, textarea and split date: `evaluate(el
  => el.value = 'x')` → `__fixture.validate()` reports the field empty / `aria-invalid=true`; then
  `locator.fill()` / `pressSequentially` → valid. Also exercises combobox, prompt popup, multiselect,
  location (hidden lat/lng set), file upload reaching `/upload`, Submit/Create Account clicks recorded.
  **AC3** the iframe frame's `page.frames()` URL origin ≠ parent origin and
  `frame.evaluate(() => location.origin)` differs; parent cannot read `iframe.contentDocument` (null).
- `challenge.test.ts`: challenge page loads with its markers; an `inject`-ed `cf-mitigated` response is
  visible to the browser via `response.headers()`; injected 429 status observed by `page.goto`.
- **AC4**: the existing `test/unit/pii-scan.test.ts` already walks `test/fixtures/**` — it must stay
  green with the new fixtures. CI: `npm run check` → `vitest run --coverage` runs the integration
  project; Chromium is already installed in CI and the browser launches headless (forced when `CI` is
  set). Add an explicit `npm run test:integration` step? Not needed—kept as one run to avoid running
  the suite twice; note in PR.

## Files
New: `test/support/fixture-server.ts`, `test/support/global-setup.ts`, `test/support/browser.ts`,
`test/fixtures/generic/form.html`, `test/fixtures/generic/iframe-embed.html`,
`test/fixtures/generic/challenge.html`, `test/fixtures/generic/recaptcha-stub.html`,
`test/fixtures/generic/shims/{model,widgets,form}.js`, `test/support/use-fixture-server.ts`, `test/integration/fixture-server.test.ts`,
`test/integration/generic-form.test.ts`, `test/integration/challenge.test.ts`.
Changed: `vitest.config.ts`, `eslint.config.js`, `README.md`/`CONTRIBUTING.md` (short note on
integration tests + `npx playwright install chromium`).

## Risks
- **Chromium not installed locally** (no `ms-playwright` cache found): run `npx playwright install
  chromium` in implement; global setup fails with a clear message naming that command.
- **`localhost` resolving to `::1`** while the alt server binds IPv4: bind the alt listener on
  `localhost` explicitly via the resolved address, or bind `127.0.0.1` and rely on the port difference
  (still cross-origin). Decide by test; the origin check is the AC.
- **Shim fidelity**: Playwright `fill` dispatches `input`, which is what real frameworks listen to — the
  shim must not accept `isTrusted`-only events or `fill` would fail too; keep validation event-based.
- **PII scan false positives** on fixture data (city names + numbers could look like street addresses):
  avoid "<number> <Word> Street" text; use the scan early.
- **Flakiness / timeouts**: one browser for the run, isolated contexts per test, no fixed sleeps
  (wait on locators / `waitForResponse`).
- `launchServer` + `connect` must use the same Playwright version — guaranteed (single dependency).
