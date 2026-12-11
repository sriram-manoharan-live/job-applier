# SRI-48 — Ashby driver: client-rendered form, resume autofill reconciliation, EEO

Builds on merged SRI-44 (field primitives + read-back), SRI-36 (`matchQuestion`, `mergeSynonyms`), SRI-45 (engine,
`loadDriver`, guard in `RunContext`), SRI-47 (needs-input → `apply resume --answers`), SRI-43 (`confirmAts`,
`urlMatches`). This is the first real driver in `src/drivers/`. Scope R9–R13, R28, Q7, Q10.

Constraint: per-driver files only — `src/drivers/ashby/` and `test/fixtures/ashby/`. No edits to shared registries
(`src/fill/match/data/synonyms.json`, `src/types.ts`, `registry.ts`, detect markers).

## Approach

### Fixture (`test/fixtures/ashby/`) — built like a rendered capture, not server HTML (Q7)
- `application.html`: what the server sends — `<div id="root">` plus an inline `window.__appData` (sanitized posting
  modeled on the Lyzr job [36][38]: generic title, synthetic org, form definition) and the shim script. No form markup
  in the HTML; the shim renders it, so the driver must wait for the client render like on the live site.
- `shims/app.js` (vanilla JS, no vendor bundles) renders from `__appData.form` the DOM shape of a rendered Ashby capture:
  `.ashby-application-form-container` → `.ashby-application-form-field-entry` blocks, each with
  `label.ashby-application-form-question-title` (required → `_required` class / asterisk) and a control named after
  the Ashby field path (`_systemfield_name`, `_systemfield_email`, `_systemfield_phone`, `_systemfield_resume`,
  `_systemfield_location`, custom UUID-ish names for custom questions). Controls:
  - text / email / tel / url inputs, a textarea;
  - resume dropzone: hidden `input[type=file]` + a confirmation element showing the accepted file name;
  - location: ARIA combobox with a debounced listbox (reuse the shape the generic `widgets.js` uses);
  - yes/no: Ashby's two-button group (`button` "Yes"/"No" with `aria-pressed`), not radios;
  - multiple choice: radio group; multi-select: checkbox group;
  - EEO/voluntary block ("U.S. Equal Employment Opportunity information"): gender, race, Hispanic/Latino,
    veteran, disability as radio groups / one select, each with a "Decline to self-identify" variant;
  - "Submit Application" button that sets `window.__fixture.submitted = true` and POSTs to `/ashby/submit`.
  - **Resume autofill simulation (Q10/R13)**: after a file is set on the resume input, the shim shows a
    "Parsing resume…" indicator (`[data-testid="resume-autofill-status"]`, `aria-busy="true"`), and after ~600 ms
    overwrites name, email, phone, LinkedIn and location with *synthetic parsed values different from the profile*
    (dispatching input/change like React would), records `__fixture.parseApplied = true`, then clears the
    indicator. A `?parse=late` variant applies one more overwrite shortly after the indicator clears, to prove the
    final verification pass catches a late write.
  - `?unknown=1` variant adds one required custom question with no synonym/answer (for AC3).
  - The shim keeps a `__fixture.model` (what the "React state" holds) so tests can assert committed values, not
    just DOM text.
- All values synthetic (reserved `555-01xx`, `example` domains); must pass `test/unit/pii-scan.test.ts`.

### Driver (`src/drivers/ashby/`)
- `index.ts` — default export `AtsDriver`:
  - `ats: 'ashby'`, `matches: (url) => urlMatches('ashby', url)`, `confirm: (page) => confirmAts(page, 'ashby')`.
  - `dangerousActions`: `{ class: 'submit', role: 'button', name: /submit application/i }` and
    `{ class: 'submit', selector: '.ashby-application-form-submit-button' }`. `verificationSenders: []` (Ashby has no
    email verification on apply; Q6 seeds real ones later).
  - `steps(ctx)` (single-page form, so no draft: on `ctx.resume` it simply refills everything, which R23 allows):
    1. **wait** for the client render (`form container` visible, bounded timeout → throw a clear error).
    2. **scan** every field entry → `{ label, required, kind, name, options }`. Classify: system field (by
       `_systemfield_*` name) or custom → `matchQuestion(label, profile, ashbyTables)`. Required + `unknown`/
       `ambiguous` → `PendingQuestion` (key `normalizeQuestionKey(label)`, type from control kind, options from the
       DOM). If any pending → yield `needs-input` (step `application`) **before** touching the form, and return.
       Optional unknown → `skipped` with reason `no answer`.
    3. **resume** step: profile `resume` path (else a `profile.answers` match for "Resume"; required and missing →
       pending question of type `file` in step 2). `fillFile` with the dropzone confirmation, then **wait for the
       parse to finish** (indicator present → wait until `aria-busy` is gone / indicator detached; bounded). Yield
       `filled` for `resume`.
    4. **application** step: fill every mapped field from the profile *after* the parse — name (`first last`),
       email, phone, links, location (`fillLocation`), yes/no (guarded click on the matching button, read back via
       `aria-pressed`), radios (`fillRadio`), checkboxes, selects, textareas.
    5. **voluntary** step: EEO block from `profile.voluntary` via the option matcher (decline variants come from
       the shared option classes).
    6. **reconcile** (R13 "profile wins"): re-read every text/location field filled in 4; any that no longer
       matches the profile is refilled once and re-verified; still different → `mismatch` (reason only, no value).
       The `application` step's `filled` result is yielded after this pass so its statuses reflect the final state.
    7. yield `{ kind: 'review', step: 'review' }`. Never clicks Submit (the guard would stop it anyway).
  - All field statuses carry `label` (page text) and never values.
- `selectors.ts` — every Ashby selector/class in one place (container, field entry, title, required marker, system
  field names, yes/no group, autofill status, submit), so SRI-57's selector refresh touches one file.
- `synonyms.json` — Ashby-specific labels merged with `mergeSynonyms(defaultTables, …)` at module load (e.g.
  "LinkedIn Profile", "Current Location", "Phone Number", "Website / Portfolio"). Full "Name" is a system field
  handled in code (it maps to two profile paths), not a synonym.
- `form.ts` (only if `index.ts` grows past ~250 lines) — scan/classify helpers, pure where possible so they unit test
  without a browser.

## Tests (100% per-file coverage on `src/drivers/ashby/*`)

- `test/integration/ashby.test.ts` (headless Chromium, fixture server, temp `JOB_APPLIER_HOME`, dummy synthetic
  profile + fake `resume.pdf`; engine deps as in `resume.test.ts`, but `loadDriver` = the **real** `src/drivers`
  loader and `resolve` stubbed to an Ashby `AtsTarget` pointing at the fixture URL):
  - **AC1**: `apply` → exit 0, `lastResult` review; every mapped field in state is `filled` (asserted by key list:
    name, email, phone, resume, linkedin, location, yes/no, multiple choice, custom mapped question, 5 EEO);
    `__fixture.submitted` false and no request to `/ashby/submit` in `server.requests`.
  - **AC2**: drive `driver.steps(ctx)` directly on a page the test owns (so the DOM is readable after the run):
    assert `__fixture.parseApplied === true` (the parse really overwrote), then read back every field from the DOM
    and `__fixture.model` and `expect` they equal the profile values. Same with `?parse=late`.
  - **AC3**: `?unknown=1` → `apply` exit 10, `pendingQuestions` has key/label/type/options, stdout/stderr contain no
    profile values; `resume <appId> --answers answers.json` → exit 0 review, and the custom field is filled.
  - Guard: a variant test where the driver's dangerous action list is checked against the fixture's Submit button
    (`createActionGuard(driver.dangerousActions)` refuses a click on it).
  - Driver registry: `loadDrivers()` on the real directory now contains `ashby` and validates its shape.
- `test/unit/drivers/ashby.test.ts`: `matches()` on Ashby / non-Ashby URLs, synonym merge, control-kind →
  `PendingQuestion.type` mapping, the timeout branches (render never appears, parse indicator never clears) via a
  tiny inline HTML page, optional unknown → skipped, refill-still-mismatched → `mismatch`.
- PII: fixture files covered by the existing repo scan test; run `npm run pii-scan` too.
- `npm run check` (typecheck, lint, 100% per-file coverage) and the full integration suite.

## Risks

- **Fixture fidelity**: modeled on a rendered capture's structure, not a byte capture (no live access in tests);
  SRI-57 refreshes `selectors.ts` against the live Lyzr page.
- **Parse timing flakiness**: the driver waits on the shim's explicit busy indicator and the final reconcile pass,
  never on fixed sleeps; late writes are covered by `?parse=late`.
- **Name field** spans two profile paths; handled in code so the shared synonym table stays untouched.
- **Detect on localhost**: the fixture URL has no Ashby URL rule; DOM markers still detect it (as in
  `detect.test.ts`). If the URL/DOM mismatch check trips, stub `detect` to the page frame in the test only.
- **Coverage**: browser-dependent branches (timeouts) need deliberately broken fixture variants; kept small.
- **Parallel Greenhouse ticket** touches only its own driver dirs; no shared-file conflicts expected.

## Advisor review (Opus): changes applied

- **Busy-marker race.** The driver now waits for the marker to *appear* (`parseStartTimeoutMs`, default 5 s)
  before waiting for it to go. A marker that never appears, or a parse that never ends, no longer fails the run.
  The read-back loop puts back anything written later. Fixture variant: `?parse=delayed`.
- **Fill twice → verify-then-refill.** Each question is fingerprinted right after its own fill. After a quiet
  spell (`settleMs`), the form is read back and only changed questions are filled again, up to `refills` rounds.
  A question still changing after that is reported `mismatch` and never `filled`. Fixture variant: `?parse=timer`
  (a clock-driven write mid-fill). Edge test: a field that keeps rewriting itself.
- **Rescan after the parse.** Indices are refreshed, and a required question the parse adds yields `needs-input`.
- **Entries without a title** (notes or section blocks) are skipped by `scan`.
- **The frame test** now uses a real `<iframe srcdoc>`.

## For SRI-57 (live-site refresh): check against the real Ashby page

- The busy-marker selector `[data-testid="resume-autofill-status"]` was invented for the fixture.
- `[role="combobox"]` is classed as location. Ashby's custom dropdowns, if they are comboboxes, would be misread.
- Autofill may come from a separate "Autofill from resume" drop area, not the Resume question. If so, the
  driver must upload there too.
- Follow-up questions that appear after an answer (e.g. "If yes, explain…") are not rescanned after the fill.
  The run then reaches review with them visibly empty, for the person to see.
