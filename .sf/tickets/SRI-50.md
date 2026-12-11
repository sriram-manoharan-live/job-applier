# SRI-50 — Jobvite driver: company-site embed resolution, form, upload and EEO

Scope R4 (Jobvite rule end to end), R9, R10, R28; ref [34]. Builds on merged code only:
SRI-42 resolver (`embeddedJob` + `jobviteCareersite` → `jobviteTarget` = `jobs.jobvite.com/<careersite>/job/<id>/apply`),
SRI-43 detection (`markers.jobvite`: app `form.jv-form`, embed slot `.jv-careersite`; `confirmAts`, `urlMatches`),
SRI-44 primitives (`fillText/Select/Radio/Checkbox/File`, read-back), SRI-36 matcher (`matchQuestion`,
`matchOption`, `mergeSynonyms`), SRI-45 engine (detect → `driver.confirm` → `steps(ctx)`; `ctx.frame` set when the
application is in a child frame; guard refusal of a submit ends at review) and SRI-47 (needs-input → exit 10,
`apply resume`).

Constraint from the ticket: per-driver files only (`src/drivers/jobvite/`, `test/fixtures/jobvite/`) plus tests;
no edits to shared registries. The registry discovers `src/drivers/jobvite/index.ts` by directory, so none are
needed. Resolution is already implemented in `src/resolve/`; this ticket proves it end to end, it does not
re-implement it.

## Approach

**Where the form lives.** The resolver always turns a company-site `?p=job/<id>/apply` link into the hosted
apply URL, so the normal path fills the hosted page directly (scope: "navigate straight to the hosted apply URL").
The driver also handles the form inside the career-site iframe: it works on `root = ctx.frame ?? ctx.page.mainFrame()`
(a `Frame` gives the same locators as `frameLocator`), so a page whose `iframe.js` embed loaded is filled in
place. No engine change.

**Form walk (label-driven, one hosted page).** The Jobvite apply page is one form with sections. The driver
reads the form's fields by section and yields one `filled` result per section:

1. `contact` — name, email, phone, address/city/state/postal code/country, links (LinkedIn, website), and the
   resume upload (`input[type=file]` labelled resume/CV → `fillFile` with `profile.resumePath`; confirmation
   element = the page's file-name text). Cover letter upload is left `skipped` (no profile source).
2. `questions` — custom/screening questions. Each field's label goes through `matchQuestion` with the Jobvite
   synonyms merged into the default tables. `path` → profile value, `answer` → `profile.answers[key]`. Booleans
   are passed as-is (the option matcher maps them to Yes/No). Unknown or ambiguous: required → collected as a
   `PendingQuestion {key: normalizeQuestionKey(label), label, type, options (non-placeholder), required}`;
   optional → `skipped` ("no answer"). If any required question is pending, the driver yields `filled` for the
   fields it did fill in this section and then `needs-input` for step `questions` (exit 10). Never guesses.
3. `voluntary` — the EEO block (gender, race/ethnicity, Hispanic/Latino, veteran, disability) from
   `profile.voluntary`; `Decline` maps to the page's "I don't wish to answer" variants through the option
   classes. An EEO question the profile cannot answer is `skipped`, never pending (it is voluntary).
4. `review` — yield `{kind:'review'}`. The driver never clicks Submit. As a second line of defence
   `dangerousActions` classifies Submit/Send Application, so a stray click is refused by the guard.

Control dispatch per field: `select` → `fillSelect`; radio group → `fillRadio`; single checkbox → `fillCheckbox`;
`textarea`/text/email/tel/url → `fillText`; file → `fillFile`. Field descriptors (label text, control, required
from `required`/`aria-required`/a `.jv-required` marker) are read from the DOM by one function in `form.ts`, so
the selectors live in one place (Q3). A missing `form.jv-form` throws a clear error (fail loudly, never fill
silently).

**Resume.** Jobvite keeps no draft, so on `ctx.resume` the driver refills every section (idempotent, R23); the
newly saved answer now matches through `profile.answers` and the run reaches review.

## Files

- `src/drivers/jobvite/index.ts` — default-exports the `AtsDriver`: `ats: 'jobvite'`, `matches` →
  `urlMatches('jobvite', url)`, `confirm` → `confirmAts(page, 'jobvite')`, `steps`, `dangerousActions`,
  `verificationSenders: []` (Jobvite sends no verification codes in this flow). Removes `.gitkeep`.
- `src/drivers/jobvite/selectors.ts` — form root, section containers (personal info, questions, EEO), field
  wrapper, label, required marker, resume input and file-name confirmation, submit button names.
- `src/drivers/jobvite/synonyms.ts` — Jobvite label variants merged with `mergeSynonyms` (e.g. "Zip/Postal Code",
  "LinkedIn Profile URL", "Mobile Phone", "Address", "Ethnicity", "Are you legally eligible to work in the
  United States?", "Will you now or in the future require sponsorship…").
- `src/drivers/jobvite/form.ts` — read field descriptors in a section; fill one field by control type; build
  `PendingQuestion`s.
- `test/fixtures/jobvite/apply.html` + `test/fixtures/jobvite/shims/form.js` — hosted apply page modelled on the
  Opentrons test job: personal info, resume upload with a file-name confirmation, a select/radio/text custom
  question set, an EEO fieldset, Submit button that records a click (`window.__submitted`). Vanilla JS shim
  reproduces framework input/change handling and the upload confirmation. `?unknown=1` adds a required custom
  question with no synonym ("How did you hear about Opentrons?" style, with options).
- `test/fixtures/jobvite/embed.html` + `test/fixtures/jobvite/iframe.js` — company career page with
  `<div class="jv-careersite" data-careersite="opentrons">` and a stub `iframe.js` that, like [34], reads
  `?p=job/<id>/apply` and injects an iframe to `{{ALT_ORIGIN}}/jobvite/apply.html` (cross-origin).
- All fixture values are synthetic (RFC 2606 domains, 555-01xx); nothing is copied from a live page.

## Tests (100% per-file coverage for every new file)

- `test/integration/jobvite.test.ts` (headless Chromium, temp `JOB_APPLIER_HOME`, injected engine deps as in
  `engine.test.ts`, real `loadDriver`):
  - **AC1 hosted**: target `applyUrl` = fixture `apply.html` → exit 0, `review`; state `fields` for every mapped
    field (contact incl. resume, questions, voluntary) are `filled`; the server records the resume upload
    attachment (name/size only) or the confirmation text shows it; `window.__submitted` is false and no POST
    reached the server; steps.log has no profile values.
  - **AC2 embed, resolved**: real `resolve()` with an injected `HttpClient` that serves `embed.html` for the
    company URL → target is `jobs.jobvite.com/opentrons/job/<id>/apply`; the run's browser context routes
    `https://jobs.jobvite.com/**` to the fixture apply page (wrapping `deps.launch`) → review, fields filled.
  - **AC2 embed, in frame**: `applyUrl` = fixture `embed.html?p=job/<id>/apply` → `iframe.js` injects the
    cross-origin frame → detection reports `via: 'frame'` → driver fills inside the frame → review.
  - **AC3**: `apply.html?unknown=1` → exit 10, `pendingQuestions` has key/label/type/options/required and no
    values; then `apply resume <appId> --answers file.json` → answer saved to the profile, run reaches review,
    the question field is `filled`.
  - Guard: a driver variant that clicks Submit (test-only) is refused in dry-run and ends at review; the
    `dangerousActions` matcher classifies the fixture's Submit button.
  - Branches: optional unknown question → skipped; ambiguous match; select option not matched → `skipped`;
    EEO with no matching option → skipped; missing form → error; resume file missing → upload mismatch.
- `test/unit/drivers/jobvite.test.ts` — `matches` (hosted URL true, others false), shape checks
  (`loadDriver('jobvite')` validates), synonyms merged (each Jobvite label maps to its profile path).
- PII scan covers the new fixtures (`npm run pii-scan` and `test/unit/pii-scan.test.ts`).
- `npm run check` (typecheck, lint, coverage 100% per file) and the full integration suite.

## Risks

- **Fixture fidelity**: the live Opentrons DOM was not captured in this ticket (no live hits in tests; R28).
  Selectors are modelled on Jobvite's public structure (`form.jv-form`, as SRI-43's marker) and kept in
  `selectors.ts`; SRI-57 live QA refreshes them. Label-driven matching limits the damage of class changes.
- **Iframe vs hosted**: real `iframe.js` builds the iframe URL itself; the stub only mimics the contract
  (`data-careersite` + `p` param). The engine's `isOtherPosting` check must accept the embed page because its
  `p` job id equals the target's — the fixture keeps them equal, and a test with a different id expects
  `unsupported`.
- **Synonym collisions**: the merged Jobvite labels must not make a label ambiguous; a unit test asserts each
  maps to exactly one path.
- **Submit safety**: the driver never targets Submit; the guard plus `dangerousActions` refuse it, and the
  fixture records any click so the test proves it never happened.
- **Shared files**: none edited. If a test helper is needed by several drivers it stays in the Jobvite test file
  for now (follow-up ticket to extract).
