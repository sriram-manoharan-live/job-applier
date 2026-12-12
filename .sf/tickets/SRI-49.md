# SRI-49 — Greenhouse driver: hosted form, react-select, location autocomplete, custom questions

Ticket text came from `.sf/plan.json` (Linear was rate-limited at plan time). Scope R9–R12, R28, M3.

Acceptance:
1. Hosted Greenhouse fixture reaches `review` with every mapped field `filled`; Submit never clicked.
2. Location autocomplete fills and the hidden lat/long inputs are set.
3. An unknown required custom question → exit 10; after answering, `apply resume` reaches review.
4. Fixtures pass the PII scan; 100% per-file coverage.

Builds on merged SRI-40 (guard), SRI-41 (`greenhouseHints`), SRI-43 (Greenhouse markers
`form#application-form.application--form`, `form#application_form`), SRI-44 (`fillText`, `fillCombobox`,
`fillLocation` with `latitude`/`longitude`, `fillFile`, `fillCheckbox`/`fillRadio`, `fillSelect`), SRI-36
(`matchQuestion`, `matchOption`), SRI-45 (registry `loadDriver('greenhouse')`, engine step loop, `RunContext.hints`)
and SRI-47 (needs-input → exit 10, `apply resume`, `RunContext.resume`). Only per-driver files are touched:
`src/drivers/greenhouse/**`, `test/fixtures/greenhouse/**` plus their tests.

## Approach and files

- **`src/drivers/greenhouse/index.ts`** — default export `AtsDriver`:
  - `ats: 'greenhouse'`; `matches(url)` = host is `boards.greenhouse.io` / `job-boards.greenhouse.io` and path
    `/<token>/jobs/<id>` (reuse `parseAtsUrl`/the rule in `src/resolve/ats-url.ts` rather than re-implementing).
  - `confirm(page)` = one of the SRI-43 Greenhouse form selectors is present (import the marker list).
  - `dangerousActions`: `{class:'submit', role:'button', name:/submit application/i}`, `{class:'submit',
    selector:'form#application-form button[type=submit]'}`, `{class:'send-verification', role:'button',
    name:/(send|resend|email).*(code|verification)/i}` (email-verification "send code" control, R3).
  - `verificationSenders`: synthetic placeholders (`no-reply@greenhouse.example`, `no-reply@us.greenhouse-mail.example`)
    with a comment that real ones are seeded per Q6.
  - `steps(ctx)` — single page, three yielded steps so resume has checkpoints; hosted Greenhouse keeps no draft,
    so every step is re-run on resume (idempotent primitives: they leave already-correct values alone):
    1. `contact` — first/last/preferred name, email, phone (`fillText`), resume upload (`fillFile` with the
       hidden `input[type=file]` and the filename chip as confirmation; profile `resume` path, skipped with reason
       when absent), cover letter skipped unless an answer exists, LinkedIn/website links (`fillText`).
    2. `location` — `fillLocation` on the `#candidate-location` react-select-style input with the hidden
       `latitude`/`longitude` inputs as commit signal, value = `profile.location` (else address city/state/country).
    3. `questions` — scan the page's custom question blocks (`.field-wrapper`/`[data-question]` in the
       fixture, modelled on the real `job-boards` markup: label element, required marker `*`/`aria-required`,
       control type: text, textarea, native select, react-select combobox, checkbox group). For each label:
       `matchQuestion` → `path` or `answer` value → the matching primitive (react-select → `fillCombobox` with the
       `.select__single-value` as `selected`; option chosen via `matchOption` inside the primitive). Booleans
       (work-auth paths) map to Yes/No option text. `unknown`/`ambiguous` + required → collect a
       `PendingQuestion` (normalized key, page label, type, options read from the open listbox / `<option>`s,
       required) and yield `needs-input` for the whole step after trying all questions (so one prompt lists
       every missing answer); optional unknowns → `skipped` "no answer".
       Hints: when `ctx.hints.expectedQuestions` is non-empty, compare against the labels found; an expected
       required question with no block on the page → field `skipped` "expected question not found" (surfaces
       in the review summary rather than failing). Location questions from metadata are covered by step 2.
    4. yield `{ kind: 'review', step: 'review' }` — never clicks Submit.
  - Split into small modules to keep files readable and coverable: `fields.ts` (selectors + per-field fill
    helpers), `questions.ts` (scan/classify/build `PendingQuestion`), `index.ts` (driver object + step generator).
  - All interaction goes through the guard/primitives — browser-boundary test must still pass (no raw
    `click`/`press`/`selectOption`; reading options uses `locator.allTextContents()` / `inputValue`).
- **`test/fixtures/greenhouse/hosted.html`** + `shims/greenhouse.js` — sanitized hosted form modelled on the
  Ordergroove job from the saved metadata (`test/fixtures/metadata/greenhouse-ordergroove.json`, [33]): same
  question labels/required flags, `form#application-form.application--form`, react-select markup
  (`.select__control`, `input[role=combobox]`, `[role=listbox]`, `.select__single-value`), location autocomplete
  that on pick sets hidden `#candidate-location-latitude`/`-longitude`, file upload with filename chip, an
  email-verification "Send code" button, "Submit application" button whose click is recorded on `window.__fixture`.
  Plus custom questions: one mapped to a profile path (work authorization react-select), one optional text, and
  `hosted-unknown.html` (or a query flag) with an extra required custom question ("How did you hear about us?",
  react-select with options) that no profile maps. Reuse the generic shim helpers' patterns but keep the shim
  self-contained in the greenhouse folder (per-driver files only). Synthetic data only (`.example` domains).

## Tests

- **`test/integration/greenhouse.test.ts`** (headless Chromium, fixture server, temp `JOB_APPLIER_HOME`, deps
  injected like `resume.test.ts` — resolver → greenhouse target with `applyUrl` on the fixture server, real
  `detect`, real `loadDriver('greenhouse')` from `src/drivers`):
  - AC1: `apply <url>` → exit 0, `status: review`; `state.json` fields all `filled` for mapped keys; fixture
    reports submit click count 0 and the "send code" click count 0; also a direct guard test that clicking
    Submit via the driver's `dangerousActions` is refused (GuardStop) in dry-run.
  - AC2: after the run, hidden latitude/longitude inputs are non-empty and the `location` field is `filled`.
  - AC3: unknown-question fixture → exit 10 with the pending question (key, label, type `select`, options,
    required) and no profile values in stdout/stderr; `resume <appId> --answers file.json` → exit 0, review,
    answer persisted to the profile.
  - Hints: pass metadata from the Ordergroove saved payload through `greenhouseHints` → expected questions all
    found (no "expected question not found"); a hint for a label absent from the page → that skipped status.
- **Unit `test/unit/drivers/greenhouse.test.ts`**: `matches` (hosted hosts, other hosts, bad paths), driver
  shape via `loadDriver('greenhouse')`, `dangerousActions`/`verificationSenders`, question classification
  helpers (pure parts: required detection, type mapping, boolean → Yes/No), missing resume path / missing
  location → skipped reasons, ambiguous match → needs-input.
- `test/unit/engine/registry.test.ts` "shipped drivers" now finds `greenhouse` — extend the assertion.
- PII scan (`npm run` pii test) covers the new fixtures automatically; check they pass.
- `npm run check` (typecheck, lint, 100% per-file coverage) plus the full integration suite.

## Risks

- **Fidelity vs. the real form**: markup is reconstructed from the public API + known react-select DOM; no vendor
  JS shipped (Q7). Selectors are centralized in `fields.ts` so a capture (R30) can correct them later.
- **react-select read-back**: commit is proved only by `.select__single-value`, never typed text (as in SRI-44).
- **Location commit**: `fillLocation` needs coordinates to *change* on click; the shim must set them only on pick.
- **Resume re-runs**: Greenhouse keeps no draft, so resume refills all steps; relies on primitives being idempotent
  (file upload re-sets the same file: `fillFile` skips when the name is already shown — on a fresh browser it
  is not, so fine).
- **100% coverage on page-scanning code**: keep branches reachable from fixtures; pure helpers unit-tested.
- **Dangerous-action matching too broad/narrow**: tested against both buttons in the fixture plus a harmless
  "Add another" button that must stay `safe`.
