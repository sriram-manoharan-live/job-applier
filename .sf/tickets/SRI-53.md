# SRI-53 — Greenhouse embedded iframe flow and EEO/demographic questions

Scope R4 (gh_jid embed end-to-end), R7, R9; M3. Depends on SRI-49 (merged: `src/drivers/greenhouse/{index,form}.ts`,
`test/fixtures/greenhouse/hosted.html` + `shims/greenhouse.js`, `test/integration/greenhouse.test.ts`).

Acceptance:
1. The embed fixture (company page + cross-origin iframe) resolves and reaches review.
2. EEO and demographic fields fill from `profile.voluntary`, including decline variants; Submit never clicked.
3. Fixtures pass the PII scan; 100% per-file coverage.

## What already exists (no change needed)

- Resolver (`src/resolve/index.ts`): a company URL with `?gh_jid=<id>` whose HTML loads
  `boards.greenhouse.io/embed/job_board/js?for=<token>` resolves to the hosted
  `https://job-boards.greenhouse.io/<token>/jobs/<id>` target. This *is* the preferred path (navigate to the
  hosted apply URL); the engine then runs the SRI-49 hosted flow unchanged.
- Detect (`src/detect`) finds a Greenhouse application inside a cross-origin child frame (`via: 'frame'`) and the
  engine passes it as `ctx.frame`; the driver already scans `ctx.frame ?? ctx.page`. `isOtherPosting` guards a
  frame/page naming another `gh_jid`/`token`.
- Matching: `synonyms.json` maps Gender / Race / Hispanic/Latino / Veteran / Disability labels to
  `voluntary.*`; `option-classes.json` has a `decline` class covering "Decline To Self Identify",
  "I don't wish to answer", "I do not want to answer", "I prefer not to answer", … so `matchOption('Decline', …)`
  picks whichever variant the page shows.

## Approach

### 1. Embedded flow (R4/R7)
Both routes are proved end-to-end, the hosted one being preferred:
- **Hosted (preferred)**: integration test runs the *real* `resolve` against a stub `HttpClient` that serves the
  company-page fixture HTML (the real resolver refuses localhost, so the client is the seam) → hosted target;
  the engine's `launch` dep is wrapped to `context.route('https://job-boards.greenhouse.io/**')` onto the
  fixture `hosted.html`, so the run navigates to the hosted URL and reaches review. No network.
- **In-frame fallback**: injected resolver returns a target whose `applyUrl` is the company page itself
  (`/greenhouse/company.html?gh_jid=<id>`). The page loads the stub embed script, which inserts
  `iframe#grnhse_iframe` pointing at the **alt origin** (cross-origin). Detect → `via: 'frame'`; the driver fills
  inside the frame and reaches review. Verify all primitives (react-select, location lat/long, file upload,
  checkbox/radio) work through a `Frame` root; fix any `page`-only call in `form.ts` (e.g. use the block's locator
  for everything; `confirm` stays page-level as the engine skips it for frames).
- Driver change: none expected beyond making sure nothing assumes the main frame; if one is found it is fixed in
  `form.ts`. `confirm()` keeps using the shared `confirmAts`-style markers.

### 2. EEO / demographic block (R9)
- **`src/drivers/greenhouse/form.ts`**
  - `sections` gains `eeo: '#eeoc_fields > .field'` (compliance: gender, Hispanic/Latino, race, veteran,
    disability) and `demographic: '#demographic_questions > .field'` (newer `demographic_questions`). Comment
    removed that defers EEO.
  - `Control` gains `radio` and `checkboxes` (group of `input[type=radio]` / `input[type=checkbox]`). Detection
    order keeps existing precedence. Fill: `radio` → `fillRadio` on the group; `checkboxes` → pick the box whose
    label `matchOption`s the value, then `fillCheckbox(…, true)` (a single-string profile answer checks one box,
    e.g. "I prefer not to answer"). Pending type: `radio` → `'radio'`, `checkboxes` → `'checkbox'` (or the
    closest `PendingQuestion['type']` that exists; check `types.ts`). This also turns SRI-49's "Which of these
    tools" from `unsupported control` into `no answer` — update that test expectation.
- **`src/drivers/greenhouse/index.ts`**
  - New step `eeo` after `questions`, filling `eeo` + `demographic` blocks.
  - **Conditional race question**: Greenhouse reveals Race only after Hispanic/Latino = "No" (the fixture
    reproduces this). The EEO fill loops: fill visible blocks, rescan, fill blocks whose key is new; stop when no
    new keys appear (bounded by block count) so revealed questions get filled.
  - Pending: questions and EEO/demographic pending are collected together; if any, one `needs-input` (step
    `questions`) lists all of them (keeps SRI-49's one-prompt behaviour). Otherwise yield `questions`, `eeo`,
    then `review`. EEO blocks are normally optional: an unmapped optional one is `skipped` "no answer".
  - `missing()` hint check already covers `compliance`/`demographic_questions` sources (labels come from
    `greenhouseHints`); EEO keys now count as "shown".
- **`src/fill/match/data/synonyms.json`**: add the demographic-question phrasings Greenhouse uses
  ("How would you describe your gender identity?", "How would you describe your racial/ethnic background?",
  "Veteran Status", "Disability Status", "Are you a veteran?", "Do you have a disability?") where not already
  covered, plus a unit test in `test/unit/fill/match/match.test.ts`.
- Never clicks Submit: `dangerousActions` unchanged; tests assert the fixture's submit counter stays 0.

### 3. Fixtures (synthetic, `.example` only)
- `test/fixtures/greenhouse/hosted.html`: add `#eeoc_fields` (react-select Gender with
  "Decline To Self Identify"; react-select "Are you Hispanic/Latino?"; hidden Race shown on Hispanic = No;
  native select Veteran Status with "I don't wish to answer"; radio Disability Status with
  "I do not want to answer") and `#demographic_questions` (checkbox group "How would you describe your gender
  identity?" with "I prefer not to answer"). Shim: reveal Race; record values in `window.__fixture.model`.
- `test/fixtures/greenhouse/company.html`: employer careers page with `<div id="grnhse_app" data-alt-origin="{{ALT_ORIGIN}}">`
  and `<script src="https://boards.greenhouse.io/embed/job_board/js?for=acme">` (resolver-visible) plus a local
  `<script src="embed/job_board.js">` stub used by the browser (the remote one is routed to the stub too).
- `test/fixtures/greenhouse/embed/job_board.js`: stub defining `Grnhse.Iframe.load()`; reads `gh_jid` from the
  page URL and inserts `iframe#grnhse_iframe` → `<alt-origin>/greenhouse/hosted.html?for=acme&token=<gh_jid>`.

## Tests

- `test/integration/greenhouse.test.ts` (or new `greenhouse-embed.test.ts` for size):
  - AC1a: real resolver + stub client on `company.html` → hosted target; routed hosted run → exit 0, `review`.
  - AC1b: company page in-frame run → detect `via: 'frame'` on the alt origin, exit 0, `review`, completed steps
    include `eeo`; frame's `__fixture.model` shows filled values and lat/long; submit/send-code counts 0.
  - AC2: profile with concrete voluntary values (e.g. gender "Female", Hispanic "No" → Race revealed and filled,
    veteran "I am not a protected veteran") and the all-`Decline` profile → each EEO/demographic field `filled`
    with the page's decline variant (`Decline To Self Identify`, `I don't wish to answer`,
    `I do not want to answer`, `I prefer not to answer`); Submit count 0; no profile values in stdout/stderr.
  - Needs-input: a required demographic question with no profile mapping joins the single pending prompt.
  - Hints: Ordergroove hints still all found; existing SRI-49 tests updated for new fields/statuses.
- Unit: synonyms additions; any pure helper in `form.ts` (control detection for radio/checkbox groups is
  covered via fixtures).
- `npm run check` (typecheck, lint, 100% per-file coverage) + `npm run pii-scan`.

## Risks

- **Fidelity**: EEO markup reconstructed (legacy `#eeoc_fields` naming, consistent with SRI-49's
  `#main_fields`/`#custom_fields`); selectors stay centralized in `form.ts` for the R30 capture refresh.
- **Decline ambiguity**: decline class vs boolean "No" overlap is already rejected by `matchOption`; a page with
  two decline-like options would be ambiguous → mismatch, which surfaces in review rather than guessing.
- **Conditional reveal loop** must terminate and not refill already-filled blocks (bounded rescans, key set).
- **Frame flakiness**: cross-origin iframe load timing; detect already polls. Routing the remote embed script in
  the browser avoids any network call.
- **Coverage**: new controls (radio/checkbox groups) must each be reached by fixtures, including the skipped and
  pending branches.
