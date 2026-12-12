# SRI-54 — Workday My Experience: resume upload, parse simulation and repeater reconciliation

Builds on SRI-52 (merged): `src/drivers/workday/steps/my-experience.ts` is today a `notImplemented` stub
(order 2, marker `applyFlowMyExpPage`); the navigator (`walk`) calls `step.fill(StepContext)` and handles Next,
validation errors and review. Widgets (`fillDate`, `fillCheck`, `fillPrompt`, `fillDropdown`) and selectors
(`byId`, `locate`, `within`, `fieldContainer`, `common`) are reused as-is. SRI-44 primitives: `fillFile`,
`fillText`, `fillMultiselect`, `fillSplitDate`, `settles`, `attempt`. Scope: R13, R14 (My Experience), Q10.

Ticket constraint: **edit only the My Experience step file and its fixture pages** (plus tests). No change to
`navigator.ts`, `widgets.ts`, `selectors.ts`, `types.ts` or `shims/workday.js`. Helpers live in the step file.

## Approach — `src/drivers/workday/steps/my-experience.ts`

Replace the stub with a real `WorkdayStep` (`name: 'my-experience'`, `order: 2`, same marker), its own selector
map (automation ids, ARIA fallbacks where useful), and `fill` that runs, in order:

1. **Resume upload.** File = `profile.resumePath ?? resolve(profile.resume)` (same rule as the Greenhouse
   driver; `RunContext.profile` is the loaded profile at run time). Missing/unreadable file → `skipped`
   (`resume`, "no resume file"), parse wait skipped. Otherwise `fillFile` on `file-upload-input-ref` with
   confirmation `file-upload-successful` (a file name already shown → `fillFile` skips; no re-upload, no parse).
2. **Wait for parse.** After an upload actually happened: wait until no `[aria-busy="true"]`/parse spinner is
   visible in the step, then until the experience + education panel counts are unchanged across two reads a
   short interval apart (bounded by the step timeout). Never fill while the parser can still inject (Q10).
3. **Repeater reconciliation (R13)** — one generic `reconcile(section, entries, spec)` used for work experience,
   education and websites:
   - Read every panel (`workExperience-<n>` / `education-<n>` / `websites-<n>` inside `workExperienceSection` /
     `educationSection` / `websiteSection`) and its identity: experience = normalized `company|title`,
     education = normalized `school|degree`, website = normalized URL.
   - **Match**: each profile entry takes the first unclaimed panel with the same identity. Further panels with an
     identity already claimed are **duplicates → deleted**. Unclaimed panels (stale parsed entries) are
     **reused** (overwritten) for unmatched profile entries in profile order; leftovers are **deleted**
     (`panel-set-delete-button`, deleting from the last so indexes stay valid). Missing panels are **added**
     (section's `add-button`, "Add"/"Add Another" ARIA fallback) and waited for.
   - **Fill** every kept panel from its profile entry, profile wins on every field: text (`jobTitle`,
     `company`, `location`, `description`; `school`, `gpa`), education `degree` dropdown and `fieldOfStudy`
     prompt when present, split dates via `fillDate` (MM/YYYY; education year-only inputs filled with the
     year), `currentlyWorkHere` via `fillCheck` **before** the end date; end date only when not current. Optional
     fields the profile lacks are **cleared** (`fillText` with `''`) so no stale parsed values remain; a
     stale-checked "currently work here" is unchecked.
   - **Count read-back**: after reconciliation, one status per section (`experience`, `education`, `websites`):
     `filled` when the panel count equals the profile count, else `mismatch`.
   - Field keys `experience[i].title`, `education[i].school`, …; labels are page text (or defaults).
   - All clicks (add, delete, checkbox) go through `ctx.guard` (none match the guard's dangerous names).
4. **Skills multiselect**: per profile skill, `fillMultiselect` on the skills prompt (`skills` search input,
   `promptOptions` listbox, `selectedItem` pills in `formField-skills`) with that single value, so each skill
   reports `filled` or `skipped` (`skills[i]`, reason from the matcher). No profile skills → nothing reported.
   Parsed skill pills not in the profile are removed (pill's delete control) — profile wins here too.
5. **Websites**: entries = `links.linkedin`, `links.github`, `links.website` that are set, reconciled as above.

A section missing from the tenant's page is omitted. Return `{ fields }` (no questions: nothing here is a
required free answer the profile cannot supply; a required field still empty shows up via the navigator's
validation-after-Next path).

## Fixtures (synthetic data only, R28)

- `test/fixtures/workday/steps/my-experience.html` — the slot: resume upload (`file-upload-input-ref`,
  `file-upload-successful`), work experience / education / website sections with add + per-panel delete
  buttons, panel templates, skills prompt multiselect (options list in `data-options`). Repeater pieces use a
  `data-exp-*` attribute, not `data-widget`, so the shared `workday.js` wiring does not trip on them.
- `test/fixtures/workday/shims/my-experience.js` — new shim. Watches `#slot` for the My Experience marker and wires
  the upload, add/delete, panel fields (text, date, checkbox hiding the end date), skills multiselect, all
  writing `window.__fixture.model` only through real events. **`autofillWithResume` simulation**: on upload, sets
  `aria-busy` for ~400 ms, then injects panels: a duplicate of a profile experience entry, a stale entry
  (wrong title, wrong dates, "currently work here" checked), a duplicate education entry with a stale GPA, a stale
  skill pill and a duplicate website. Query: `?parsed=1` = panels already injected on load (autofill on the start
  page), `?noparse=1` = upload injects nothing. Exposes `window.__fixture.experience()` returning the final panel
  values for assertions.
- `test/fixtures/workday/apply.html` — one added `<script src="shims/my-experience.js">` line (the slot is
  injected by `innerHTML`, so a step's script cannot ride in its own HTML). Deviation from "only the step's
  fixture pages", the smallest possible one; noted in the PR.
- A synthetic resume PDF fixture (tiny file, no PII) for the upload.

## Tests

- `test/integration/workday-experience.test.ts` (Chromium, fixture server, real guard in dry-run):
  - **AC1**: `?step=my-experience` with profile of 2 experience + 2 education entries; upload triggers the
    simulated parse; step yields `filled`; `__fixture.experience()` equals exactly the profile's entries (same
    count, no duplicates, no stale title/dates/GPA/location). Same with `?parsed=1` (entries pre-injected),
    and with no profile experience (all parsed panels deleted).
  - **AC2**: every experience start/end date status and every `currentlyWorkHere` status is `filled`; current
    job → end date absent and checkbox checked; stale-checked box → unchecked, end date filled.
  - **AC3**: profile skills `[known A, known B, Unknown]` → A and B `filled` and present as pills, Unknown
    `skipped`; stale parsed skill pill removed.
  - Resume: already-shown file → `skipped`, no parse; missing resume file → `skipped` and filling continues.
  - Flow: from `apply.html` the walk now passes My Experience and stops at the next stub
    (`application-questions`); delete/add clicks recorded, no submit click.
- Unit (`test/unit/workday/my-experience.test.ts`): identity/normalization, the match planner (pure function:
  claimed/duplicate/reuse/delete/add decisions) over table cases, resume path resolution, parse-wait timeout
  and branches hard to reach in Chromium with fake locators.
- Update SRI-52 tests that assert the stub: `workday-driver.test.ts` AC1, `workday-engine.test.ts`, and
  `steps.test.ts` (exclude my-experience from the not-implemented loop) now expect `application-questions`.
- AC4: `npm run check` with 100% per-file coverage; PII scan passes over new fixtures.

## Risks

- **Real automation ids unverified** (`workExperience-<n>`, `currentlyWorkHere`, `file-upload-input-ref`,
  `panel-set-delete-button`, `add-button`, `skills`): kept in the step's selector map with ARIA fallbacks;
  verify in live QA (R30).
- **Parse timing**: real Workday parses mostly at "Autofill with Resume" on the start page, not here; the
  step handles both (pre-injected panels and a parse after upload). Stability-based wait could stop early
  on a very slow parser — bounded by the timeout and re-checked by the navigator's validation-after-Next.
- **Education dates** vary by tenant (year-only vs. MM/YYYY): handle both by which inputs exist.
- **Panel re-render after delete** shifts indexes: delete from the last, re-read panels after each
  add/delete instead of caching locators.
- **Coverage at 100%** for the wait/race branches: pure planner + fake-locator unit tests.
- **Scope**: shared `apply.html` gets one script line; everything else stays inside the step file, its
  fixture slot and its own shim.
