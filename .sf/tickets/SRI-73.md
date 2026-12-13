# SRI-73 — Portal profile and answers editor that feeds pending applications

Adds R39 (scope addendum), keeping R3/R11/R12, R19 (one run at a time), R24 (no values in logs), R25 (0600).
Builds on merged SRI-71 (`startPortal`, `apiRoutes` with `GET/PUT /api/profile`, `GET/PUT /api/answers`,
`POST /api/applications/:id/answers`, `POST …/resume`, `JobRunner`, `GET /api/jobs/current`, static allowlist,
strict CSP, request log = method + route pattern + status) and SRI-47 (`apply resume --answers`, `checkAnswers`,
`saveAnswer`, `resumePoint`). The server/API already exists; this ticket adds the editor UI, a few endpoints, the
backup, the "profile changed since fill" flag + re-fill, and the tests.

## Decisions (made without asking)

- **One profile write path with backup** — new `src/profile/save.ts` `writeProfile(path, raw)`: `realpath`,
  `parseProfile` (same schema as CLI; throws `ProfileError` with `{ path, message }` issues, no values), copy the
  current bytes to `<real>.bak` with `writeFileAtomic` (0600, one previous version), then `writeFileAtomic` the
  new JSON (0600). `saveAnswer` and the portal's `saveProfile` both use it, so CLI and portal saves behave the same.
- **Answers bank per key** (no whole-bank PUT from the editor, so a save never drops an answer a resume child
  wrote meanwhile; all inside the existing `serial` queue):
  - `GET /api/answers` → `{ answers: [{ key, value, usedBy: [{ appId, company, title, status }] }] }`.
    `usedBy` is derived (no new persisted state): stored applications whose `fields` have a `filled` entry whose
    `normalizeQuestionKey(label ?? key)` equals the answer key, plus apps whose pending questions have that key.
    Documented as "applications that asked this question".
  - `POST /api/answers/edit` `{ key, value, previousKey? }` → key normalized with `normalizeQuestionKey`, value
    via `AnswerValueSchema`; rename = remove `previousKey` + set `key` (409 if `key` exists and differs).
  - `POST /api/answers/remove` `{ key }` → 404 if absent. Search is client-side over the list.
  - Existing `PUT /api/answers` stays (API compatibility) but now writes through `writeProfile`.
- **Profile changed since fill** — `src/portal/freshness.ts` `profileFreshness(profilePath, states)`: loads the
  profile with `loadProfile` (resume path resolved), computes `applicationProfileFingerprint` once per request and
  compares with each state's `profileFingerprint`. Flag only applications whose tracker status is before submit
  (`draft | needs-input | blocked | at-review`) and whose state is not `finished`; submitted/later are never
  flagged nor changed. `GET /api/applications` and `/:id` gain `profileChanged: boolean` (an unreadable profile or
  résumé → `false` plus a `profileError` flag, never a 500 with a path).
- **Re-fill** — `POST /api/applications/:id/refill` → 409 unless flagged open (not finished, status before submit),
  409 while a job runs; starts `apply <stored applyUrl> --json …runArgs` through the `JobRunner` (the non-resume path already
  restarts a stored appId with the current profile and stops at review — never submits). `202 { job }`.
- **Live job status** — the UI polls `GET /api/jobs/current` every second while a job is `running` (no SSE: keeps
  the server simple; CSP `connect-src 'self'` covers it), then reloads the application. The job object gains
  `kind: 'resume' | 'refill'`. One job at a time is already enforced (409).
- **Dummy profile** — `src/profile/dummy.ts` exports `DUMMY_PROFILE` (`dummy: true`, obviously synthetic values on
  `example.test`, passes the PII scan). `GET /api/profile/dummy` returns it; the editor's "Load dummy profile"
  puts it in the form (nothing is written until Save, and Save keeps a `.bak`). The page shows a red **DRY-RUN**
  banner when `session.dryRun` or the profile in the editor has `dummy: true` (a dummy profile is always dry-run
  in the CLI, so children started by the portal are dry-run too).
- **UI** (vanilla ES modules, no external URLs, CSP-clean: no inline script/style, DOM built with
  `textContent`, never `innerHTML` with data): `index.html` gets three sections switched by hash
  (`#applications`, `#profile`, `#answers`). New assets added to the `ASSETS` allowlist:
  - `profile-form.js` (pure, no DOM): `fromProfile(profile) → entries` and `toProfile(entries, base) → profile`
    for the schema v1 sections: person, preferredName/pronouns, contact, address, links, work authorization
    (two booleans + extra keys preserved from base), experience and education repeaters (`experience.0.title`…,
    add/remove rows), skills (one per line), voluntary. Empty optional strings are omitted; unknown top-level keys,
    `answers`, `resume`, `dummy` kept from `base`. `issueField(path)` maps a server issue path to the input name.
  - `profile.js` — renders the form, Save → `PUT /api/profile`; 400 issues shown next to their inputs and in an
    `role="alert"` summary (messages only, never values).
  - `answers.js` — list + search box + edit/rename/delete per key with "used by" links.
  - `pending.js` — on the application view for `needs-input`: one input per pending question by type (select/
    radio → select, multiselect/checkbox with options → checkboxes, checkbox → yes/no, date, text/textarea; `file`
    → path text input), Save → `POST …/answers`, Resume → `POST …/resume`, then live status; "Profile changed since
    fill" badge with Re-fill button.
  - `app.js` stays the bootstrap (session, CSRF header helper, router); shared `api.js` for fetch with the CSRF
    header and JSON errors.
- **Coverage** — narrow the exclusion: only the DOM modules (`app.js`, `api.js`, `profile.js`, `answers.js`,
  `pending.js`) stay excluded (browser-only, covered by the Playwright tests); `profile-form.js` is pure and is
  measured at 100% by node unit tests. All `src/portal/*.ts` and `src/profile/*.ts` stay at 100% per file.
- **Logging** — new routes log through the same pattern line; no handler logs bodies. Error messages are fixed
  strings (no keys or values echoed).

## Files

- `src/profile/save.ts` (new), `src/profile/answers.ts` (use `writeProfile`), `src/profile/dummy.ts` (new),
  `src/profile/index.ts` (exports).
- `src/portal/api.ts` — answers edit/remove/usedBy, profile dummy, refill, `profileChanged`; `saveProfile` →
  `writeProfile`.
- `src/portal/freshness.ts` (new), `src/portal/jobs.ts` (`kind` on `Job`), `src/portal/static.ts` (allowlist).
- `src/portal/public/{index.html,app.css,app.js,api.js,profile-form.js,profile.js,answers.js,pending.js}`.
- `vitest.config.ts` (exclusion list), `eslint.config.js` if browser globals need declaring for the new files.

## Tests (100% per-file)

- `test/unit/profile/save.test.ts` — valid write 0600, `.bak` holds previous bytes (0600), invalid profile → issues
  without values and nothing written, symlinked profile written at its realpath, first save with no previous file.
- `test/unit/profile/answers.test.ts` (extend) — `saveAnswer` keeps a backup; key normalization cases
  (case, accents, punctuation, apostrophes, whitespace-only → error).
- `test/unit/portal/profile-form.test.ts` — round-trip `toProfile(fromProfile(p), p)` equals `p` for the synthetic
  and dummy profiles; empty optional fields dropped; repeaters add/remove/reindex; skills split/trim; booleans;
  unknown keys and `answers` preserved; `issueField` mapping; the produced object passes `parseProfile`, and a
  missing required field produces the schema issue on the expected input name.
- `test/unit/portal/api.test.ts` (extend) — answers list with `usedBy`, edit (normalizes, rename, conflict 409,
  invalid value 400), remove (404), dummy endpoint, refill (202 / 409 not flagged / 409 submitted / 409 busy),
  `profileChanged` true after a profile edit for open apps and never for submitted ones, `.bak` + 0600 after PUTs,
  request log contains no seeded profile or answer values.
- `test/unit/portal/freshness.test.ts` — fingerprint match/mismatch, finished, submitted status, unreadable résumé.
- `test/unit/portal/jobs.test.ts`, `static.test.ts` (extend) — `kind`; new assets served, no external origins.
- `test/integration/portal-ui.test.ts` (Playwright, shared Chromium from `test/support/browser.ts`): portal started
  in-process with `startPortal` on a temp home and a dummy profile.
  - edit a profile field and Save → file updated, mode 0600, `.bak` present; reload shows the value.
  - clear the email / enter a bad one and Save → inline validation error shown, file unchanged.
  - answers tab: search, edit, delete.
  - DRY-RUN banner visible; "Load dummy profile" fills the form.
  - **Resume flow (AC2)**: the runner's spawner runs `test/support/portal-resume-child.ts`, which calls `main()`
    with the real resume command and engine deps pointed at the Greenhouse `extra.html` fixture (real driver, real
    detection, real Chromium launch — only `resolve`/`getJobHints`/lock injected, as in `greenhouse.test.ts`).
    Seed: run the app to `needs-input` the same way; in the page answer both pending questions, press Resume, see
    the live status go running → finished/review, and the tracker shows `at-review` and the profile has the saved
    answers. Fixture only; nothing is ever submitted.
  - profile change flags the open app "profile changed since fill"; Re-fill starts a job (stub child) and a
    submitted app shows no flag/button.
- `npm run check` (typecheck, lint, coverage at 100% per file) and the full integration suite.

## Risks

- **SRI-72 (board UI) touches the same public files** — kept to new modules and small edits in
  `index.html`/`app.js` to limit merge conflicts; sync_main resolves the rest.
- **`usedBy` is derived**, not a usage log: a field filled from the answers bank is matched by its normalized label.
  Good enough for R39; an exact usage record would need engine changes (out of scope).
- **Resume E2E in a child process** needs engine deps injected; the child harness lives under `test/support/` and
  never reaches a real ATS.
- **Profile edits while a run is in flight**: writes are atomic; the run keeps its loaded profile and the
  fingerprint flag surfaces the change afterwards.
- **Dummy profile values in `src/`** must pass the pre-commit PII scan — use reserved `example.test` data.
