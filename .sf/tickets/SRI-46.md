# SRI-46 — `apply capture <url>`: sanitized DOM snapshots for fixture authoring

Implements R30 (refs R27, Q3, Q7). Builds on merged SRI-45 (`src/engine/run.ts` resolve → lock → launch path,
`EngineDeps`, `createRunCommand`, `main` hold/JSON handling), SRI-44 (fill primitives, used only by tests to fill the
generic form), SRI-27-era hygiene (`src/hygiene/pii.ts`: `scanText`, `formatHits`, `profileValues`) and
`src/home/layout.ts` (`captures` dir, 0700). `src/cli/commands/capture.ts` is today `notImplemented('capture')`;
`main.ts` already parses `capture <http(s) url>`.

## Approach and files

- **`src/engine/run.ts`** — extract the URL branch of `run()` into an exported `resolveUrl(url, deps)` returning an
  `AtsTarget` or the same blocked/unsupported/error `CommandOutcome` `run()` returns today (needs-employer-link message
  kept). `run()` calls it; behaviour unchanged (existing engine tests cover it).
- **`src/capture/index.ts`** (new) — `capture(url, options, deps)`:
  1. **Dry-run guard first**: refuse unless `isDryRun(profile)` (profile `dummy: true`) → `{kind:'error', step:'capture',
     message:'capture runs only with the dummy profile (dry-run)…'}` before resolve, lock or browser. A non-dummy
     profile without `--live` is still refused: the ticket says "non-dummy", and captures of real-profile sessions are
     what R27 exists to keep out of the repo.
  2. `resolveUrl` → blocked/unsupported outcomes as in the engine.
  3. `acquireLock(host, 'dry-run')` (busy → error, same message as engine), `launch({headless, handleSignals:false})`,
     `page.goto(target.applyUrl)`. No guard, no driver, no clicks: capture only reads; the candidate drives the headed
     window by hand.
  4. Loop: `--once` → capture once after load. Otherwise `deps.waitForEnter()` (default: `node:readline` on stdin,
     prompt "Press Enter to capture this page, q + Enter (or Ctrl-D) to finish" on stderr) → capture → repeat; ends on
     `q`/EOF, page/context close, or SIGINT/SIGTERM/SIGHUP (reuse `signals` from `engine/hold.ts`).
  5. Each capture: `snapshot(page)` → write `<home>/captures/<host>/<NN>-<slug>.html` (mode 0600, host dir 0700). `NN`
     is two digits continuing after the highest existing `NN-` in that dir, so reruns never overwrite. `slug` = last
     path segment of the page's current URL, lowercased to `[a-z0-9-]`, ≤40 chars, else `page`. `host` = hostname of
     `target.applyUrl` (one directory per run, even across redirects). Child frames with a document (iframe embeds,
     Greenhouse/Jobvite embeds, Q7) are written alongside as `<NN>-<slug>.frame-<k>.html`.
  6. PII scan each written file with `scanText(html, {file: <path relative to captures root>, extraValues:
     profileValues(profile)})`; report `formatHits` lines (file:line + pattern only, never text) and the file list in
     the outcome message. Hits do not fail the capture (it is a local file); the README workflow says a fixture is
     committed only once the scan is clean.
  7. Outcome `{kind:'review', step:'capture', message}`; browser closed and lock released in `finally`.
- **`src/capture/snapshot.ts`** (new) — `snapshot(frame)`: one inline `frame.evaluate(() => …)` (the browser-boundary
  test requires inline functions) that clones `document.documentElement` and on the clone:
  - removes `<script>`, `<noscript>`, `<link rel=preload|modulepreload as=script>`, `<base>`; removes every `on*`
    attribute and `srcdoc`; replaces `javascript:` URLs with `#`;
  - inputs: removes `value` (except `button|submit|reset|image|radio|checkbox`, whose value is option identity) — this
    also clears hidden inputs (CSRF tokens, react-select values); removes `checked`; empties `<textarea>`; removes
    `selected` on `<option>`; clears `contenteditable` text and `aria-valuenow/aria-valuetext`;
  - strips query **and fragment** from URL attributes (`href src action formaction poster data cite` and each `srcset`
    candidate), keeping relative URLs relative. Decision: fragments are stripped too since they carry OAuth/session
    tokens as often as queries do.
  Returns `<!doctype html>\n` + `outerHTML`. Serialising a clone writes attributes only, so live `.value`/`.checked`
  properties never reach the file; the explicit attribute clearing covers frameworks that reflect values into
  attributes. Header comment: `<!-- job-applier capture: <origin+path> -->`.
- **`src/cli/commands/capture.ts`** — `createCaptureCommand(deps)` (lazy-imports `src/capture`, like `run.ts` does the
  engine) passing `args[0]`, `profile`, `headless`, `once`. **`src/cli/main.ts`** — add `--once` boolean (valid only with
  `capture`; error otherwise), list it in USAGE.
- **README** — "Authoring fixtures" section: capture (`apply capture <url> --profile ~/.job-applier/dummy/profile.json`,
  Enter per step / `--once`) → trim to the elements the driver touches → add a vanilla-JS shim under
  `test/fixtures/<ats>/shims/` for behaviour (no vendor JS, Q7) → `npm run pii-scan` (and the capture's own report) →
  commit. Note captures live in `~/.job-applier/captures/` and are never committed directly.

## Tests

- **`test/integration/capture.test.ts`** (headless Chromium, fixture server, temp `JOB_APPLIER_HOME`; `resolve` and
  `acquireLock` injected because the resolver refuses loopback):
  - AC1: generic form fixture; the injected `waitForEnter` fills it on the first call (fill primitives: distinctive text
    in `#fullName`/`#summary`, country select, radio, consent checkbox, combobox) and returns true, then false. Assert the
    file `captures/127.0.0.1/01-form.html` exists (mode 0600) and contains none of the distinctive strings, no
    `checked`/`selected` attribute, empty textarea, no `<script`, no ` on\w+=`.
  - New fixture `test/fixtures/generic/capture.html` (RFC 2606 only): inline + external script, `onclick`/`onload`,
    links/img/form action with `?utm=…#tok`, `javascript:` link, hidden input with a token, an iframe → assert all
    sanitised, URLs keep path but lose query/fragment, frame file written.
  - AC3: page gets a planted address built at runtime (`[user, 'quill.io'].join('@')`, so this repo's PII scan stays
    clean) injected into the body → outcome message contains `<file>:<line>  email` and never the address; the JSON
    result/stderr from `main` contain no address.
  - `--once` path through `main(['capture', url, '--once', '--headless', '--json'], …)` with registry deps → exit 0.
  - Second run in the same home numbers from `02`.
- **Unit `test/unit/capture/capture.test.ts`** with fake page/launch deps for branches: AC2 non-dummy profile refused
  (exit 1 via `main`, resolve/launch/lock spies never called); resolve blocked/unsupported/throws; lock busy; launch
  failure; goto failure; page closed while waiting; signal during wait; EOF/`q`; cleanup failure appended to message;
  slug and numbering helpers; default stdin reader over a `PassThrough`.
- `test/unit/cli/main.test.ts`: `--once` accepted with capture, rejected elsewhere; capture registry entry is no longer
  `notImplemented`.
- `npm run check` (typecheck, lint, 100% per-file coverage), PII scan of tracked files, browser-boundary test.

## Risks

- **Coverage of the inline `evaluate` body**: CONTRIBUTING says browser code belongs in `page-scripts/*.js` (excluded),
  but the boundary test forbids string scripts. `guard.ts` already uses inline functions at 100%; follow it. If v8
  reports the body uncovered, fall back to a `src/capture/page-scripts/` module exported as a function (excluded path)
  and passed inline-by-reference only if the boundary test allows; otherwise note it.
- **Values that leak outside form controls** (chips/pills a widget renders from the selection, `data-*` attributes):
  not cleared by design (the ticket lists inputs/textareas/options); the PII scan is the backstop and the README trim
  step covers it. Option labels the widgets render are fixture text, not profile values.
- **stdin in tests**: the Enter loop is driven through an injected `waitForEnter`; the default reader is tested with a
  stream, never real stdin.
- **Real home writes**: tests set `JOB_APPLIER_HOME` and inject the lock.
- **Headed only in practice**: the Enter loop needs a visible window; `--headless` is allowed (useful with `--once` and in
  tests) but not documented for authors.
