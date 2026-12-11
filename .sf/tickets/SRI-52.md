# SRI-52 — Workday driver core: step registry, navigation, validation-after-Next, widgets, My Information

Builds on the merged SRI-45 engine (`loadDriver` discovers `src/drivers/<ats>/index.ts`; `run.ts` drives
`driver.steps(ctx)` and maps `filled`/`needs-input`/`blocked`/`review`), SRI-47 (`resume`, `pendingQuestions`,
answers saved to `profile.answers`), SRI-44 primitives (`fillText`, `fillCombobox` with `trigger`, `fillRadio`,
`fillCheckbox`, `fillSplitDate`, `pickOption`, `attempt`/`settles`/`verified`), SRI-40 guard, SRI-36
`matchQuestion`/`matchOption`, SRI-43 Workday DOM marker and the SRI-35 fixture server/Chromium harness. Reuse the
shared contracts in `src/types.ts`; do not fork them. Account sign-in/creation is SRI-56 (workday-account), My
Experience SRI-54, Questions/Disclosures/Self Identify/Review SRI-55: this ticket ships their **stubs** only.

## Approach

### Layout (R14, Q3) — `src/drivers/workday/`

- `index.ts` — default-exports the `AtsDriver` (`ats: 'workday'`, `matches` = `parseAtsUrl(url)?.ats === 'workday'`,
  `confirm` = the Workday marker selectors from `src/detect/markers/workday.ts`, `dangerousActions` (Review page's
  footer Next/"Submit", `createAccountSubmitButton` → create-account), `verificationSenders: []` (SRI-56 fills it)).
  `steps(ctx)` is the navigator loop below. Registering it is just adding the file (registry is directory-based).
- `selectors.ts` — `Selector = { automationId: string; role?: AriaRole; name?: RegExp }` and
  `locate(root, sel)` = `[data-automation-id="…"]` `.or(getByRole(role, { name }))` (ARIA fallback). Shared ids:
  progress bar, page footer Next (`pageFooterNextButton`), error banner/messages (`errorBanner`, `errorMessage`),
  `formField-<x>` containers.
- `steps/types.ts` — `WorkdayStep { name; marker: Selector; selectors: Record<string, Selector>; fill(ctx: StepContext):
  Promise<StepFill> }` where `StepFill = { fields: FieldStatus[] } | { questions: PendingQuestion[] }`.
- `steps/<step>.ts`, one per R14 step, each with its **own** selector map keyed by `data-automation-id`:
  `account.ts`, `my-information.ts`, `my-experience.ts`, `application-questions.ts`, `voluntary-disclosures.ts`,
  `self-identify.ts`, `review.ts`. All but `my-information` (and `review`, whose only job is "yield review", which the
  navigator does from the marker) are stubs built by `notImplemented(name, marker)`: `fill` throws
  `StepNotImplemented` ("Workday step not implemented: <name>"). Order lives in the step files (`order: number`).
- `steps/index.ts` — the step registry: `readdir` of `steps/`, dynamic `import()` of each `*.ts` other than
  `types.ts`/`index.ts`, validate shape, reject duplicate names/markers, sort by `order`. Same pattern as
  `drivers/registry.ts` so later tickets add/replace a file without touching a central list. Directory is a parameter
  for tests.
- `navigator.ts`:
  - `currentStep(root, steps)` — the step whose marker is visible (waits up to a timeout). None visible → throw
    `StepMarkerMissing` naming the **expected** step (the next one in order after the last completed step, or "first
    step") and the URL path (Q3: fail loudly, never fill silently). Two visible → also loud.
  - `advance(ctx, step)` — click Next through the guard; then wait until either the marker changes (advanced) or
    validation errors appear (`errorMessage` / `aria-invalid="true"` inside the step). Returns
    `{ kind: 'advanced' } | { kind: 'errors'; errors: { key; message }[] }`, mapping each error to a field key via the
    step's `formField-*` containers (unmapped → key `validation`). Messages are page text, redacted by the engine.
  - Loop in `index.ts`: detect step → `review` marker yields `{ kind: 'review' }` → else `fill` → `questions` yield
    `needs-input` (no Next click) → errors after Next: re-fill once (fill is idempotent: primitives skip already
    matching values) and Next again → still errors: yield `filled` with those fields as `mismatch`
    (`reason: 'validation: <message>'`) then `review` at that step, so the run stops with the problem visible in the
    kept-alive window and listed in the result. (Decision: reporting beats an error exit; the human fixes it in the
    open browser. Noted in the PR.) On success yield `filled` and loop. Guard: a stuck loop (same step after advance
    with no errors) → throw naming the step.
  - Resume: Workday keeps drafts, so the navigator always starts from the step the page shows; `completedSteps` is
    not needed to skip.
- `widgets.ts` (on the SRI-44 primitives):
  - `fillPrompt` — Workday prompt popup: `fillCombobox` with `trigger` = the field's prompt button/icon, `input` =
    the popup search (`searchBox`), `listbox` = `promptOption` list, `selected` = `selectedItem` pill.
  - `fillListbox` — Workday button dropdown (`aria-haspopup="listbox"`, no search): guarded click to open, read
    `[role=option]` names, `matchOption`, guarded click by name, read back the button text. Ambiguous/none → skipped,
    Escape closes.
  - `fillDate` — `dateSectionMonth-input` / `dateSectionYear-input` (optional day) → `fillSplitDate`.
  - `fillCheck` / `fillYesNo` — `fillCheckbox` / `fillRadio`.
- `steps/my-information.ts` — fields by `data-automation-id`, ARIA label fallback: source ("How Did You Hear About
  Us?" prompt), previous worker (`candidateIsPreviousWorker` radio), country (listbox), legal first/last name,
  address line 1/2, city, state (listbox), postal code, email (when present), phone device type (listbox),
  country phone code (prompt), phone number, extension (skip when empty). Values via `matchQuestion(label, profile)`
  on the page's own label, so answers saved by SRI-47 apply. A **required** field with no profile value/answer
  (typically source and previous worker) → `questions` (PendingQuestion with options read from the widget) instead
  of guessing. Optional absent fields are omitted from the result. Labels in `FieldStatus.label` are page text.

### Fixtures (R28, synthetic data only)

- `test/fixtures/workday/apply.html` + `shims/workday.js` — a signed-in multi-step shell: progress bar, a `main`
  slot that fetches `steps/<step>.html`, a footer Next button, and the Workday widget shims (prompt popup with
  delayed options, button listbox, split date, radio, checkbox) committing to `window.__fixture.model` only through
  real input/click events (reuse `generic/shims/model.js`). Next validates required fields of the current slot and
  shows `errorMessage`s or moves on. Query shims: `?step=<name>` to start elsewhere, `?inject=<field>` clears that
  field and raises an error on the first Next only (fixable), `?reject=<field>` errors on every Next (reported),
  `?nomarker=1` renders a step without its marker.
- `test/fixtures/workday/steps/<step>.html` — one slot per R14 step (account, my-information, my-experience,
  application-questions, voluntary-disclosures, self-identify, review); the non-My-Information slots contain only
  the marker and a heading for later tickets to fill in. The review slot's footer button reads "Submit".

## Tests

- `test/integration/workday-driver.test.ts` (Chromium, fixture server, real guard in dry-run, synthetic profile):
  - AC1: from `apply.html`, the driver yields `filled` for `my-information` with every field `filled`, the model
    holds the expected values, and the page shows the My Experience marker; the next iteration throws
    `Workday step not implemented: my-experience`.
  - AC2: `?inject=phone` → one Next fails, field re-filled, step advances, result `filled`. `?reject=phone` →
    `filled` with `phone` `mismatch` (`validation: …`) then `review` at `my-information`; Next was clicked twice.
  - AC3: `?nomarker=1` → throws `StepMarkerMissing` whose message names the step.
  - Missing source/previous-worker answers → `needs-input` with options; with answers in `profile.answers` → filled.
  - Review slot → `review` without clicking "Submit" (`fixture.clicks` has no submit).
  - Engine end-to-end: `run` via `main([...fixture url, '--headless', '--json'])` with injected resolve/detect
    (loopback), real `loadDriver('workday')` → exit 1 error naming my-experience (stub), state records
    `my-information` completed. Proves the registry picks up the driver.
  - Widgets: prompt, listbox (match / ambiguous / none / read-back mismatch), date, checkbox on fixture controls.
- Unit: `steps/index` registry (temp dirs: valid, bad shape, duplicate name, ignores types/index), AC4 test that
  every R14 step name has `src/drivers/workday/steps/<step>.ts` and `test/fixtures/workday/steps/<step>.html`, stub
  throws with its name, `selectors.locate` fallback, navigator branches hard to reach in Chromium (two markers,
  stuck loop, unmapped error) with fake locators, `matches`/`confirm`.
- AC5: PII scan (`test/unit/pii-scan.test.ts`) passes over the new fixtures (names like "Zebulon Quillfeather",
  555-01xx numbers, `.example` emails); `npm run check` with 100% per-file coverage. `loadDrivers()` over the real
  `src/drivers` (registry test) now validates the Workday driver.

## Risks

- **Real `data-automation-id` values are unverified** (Q3): used ones come from public captures/blog posts; keep them
  in the per-step maps with ARIA fallbacks and verify in live QA (R30). Fixture ids mirror the maps.
- **Coverage at 100% per file** for navigator/widgets: budget unit fakes for timeout/race branches.
- **Guard classification**: Workday's "Save and Continue" must classify safe; Review's "Submit" must stop. Test both.
- **Engine `loadDrivers()` test** now imports the Workday driver and its step registry: the dynamic import of
  `steps/` must work under Node type stripping and Vitest (resolve from `import.meta.url`).
- **Scope creep**: account gate, experience, questions are later tickets; stubs only, failing loudly.
