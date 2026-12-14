# SRI-95 — Greenhouse: driver does not recognise the job-boards.greenhouse.io page (live QA link 3)

## Problem
SRI-57 live QA, link 3: a dry run on `https://job-boards.greenhouse.io/ordergroove/jobs/8752556002`
ended `error` at step `fill` with "Greenhouse form not recognized: no application fields found"
(exit 1). The expected result is `review`. The page redirects to the company site
`www.ordergroove.com/jobs/?gh_jid=8752556002`. That page embeds `iframe#grnhse_iframe`
(`job-boards.greenhouse.io/embed/job_app`, `scrolling="no"`, about 3900px tall) and shows a cookie
banner at the bottom left. The screenshot shows the posting text with no form in view, because the
form sits further down inside the frame.

## Root cause (from the existing read-only capture `~/.job-applier/captures/job-boards.greenhouse.io/01-jobs*.html`, plus a public SSR fetch of a second new-layout posting)
Detection is fine: `form#application-form.application--form` is still the marker, and the frame was
found (`via: 'frame'`). The failure comes from `fillPage`, which scans only the **legacy** sections
`#main_fields > .field`, `#custom_fields > .field`, `#eeoc_fields`, `#demographic_questions`. The
current job-boards (Remix/React) layout has none of these:

| What | Driver expects (legacy) | Live job-boards layout |
| --- | --- | --- |
| main fields | `#main_fields > .field` | first `div.application--questions` (holds `#first_name`) `> div.field-wrapper` |
| custom questions | `#custom_fields > .field` | second `div.application--questions` (starts with `<hr>`) `> div.field-wrapper` (`field-wrapper--multiline` for textarea) |
| phone | `.field` with a country picker beside the input | bare `<div>` (not a field-wrapper) `> fieldset.phone-input` holding `.phone-input__country` (react-select `#country`, label "Country*", **required**) and `.phone-input__phone` (`input#phone[type=tel]` plus intl-tel-input with a hidden `iti__search-input[role=combobox][type=search]`) |
| label | `:scope > span, legend, label` | `label.label` / `label.select__label` with `<span aria-hidden>*</span>`; a file uses `div.upload-label` with `span.required`; there are `label.visually-hidden` "Attach" / "Enter manually" labels for the file buttons, and a `legend.visually-hidden` "Phone" |
| required | trailing `*`, `[aria-required=true]`, `[required]` | the same signals (`aria-required="true"`, hidden `input[required]` beside a required react-select). The cover-letter group has `aria-required="false"` |
| location | combobox plus hidden `input[name*=latitude]` | react-select `#candidate-location`, label "Location (City)*", **no latitude/longitude inputs** and a "Locate me" button |
| resume | `input[type=file]` plus `.filename` | `div[role=group].file-upload` > `input#resume.visually-hidden[type=file]`. The post-upload name element has not been seen yet (see Risks) |
| EEO | `#eeoc_fields > .field` | `div.eeoc__container > div.eeoc__question__wrapper` (react-select comboboxes: gender, hispanic_ethnicity, veteran_status; disability may follow) |
| submit | `form#application-form button[type=submit]` | the same (`.application--submit button[type=submit]`). It stays matched as dangerous |

Legacy `boards.greenhouse.io` forms still exist, so both layouts must keep working.

## Approach
1. **Selectors** (`src/drivers/greenhouse/form.ts`, `sections`). Each section becomes a union of
   the legacy and the job-boards selectors. `querySelectorAll` keeps document order.
   - `main`: `#main_fields > .field, .application--questions:has(#first_name) > .field-wrapper,
     .application--questions:has(#first_name) :is(.phone-input__country, .phone-input__phone)`.
     The phone's country picker and number become two blocks, because the bare phone `<div>` is not
     a field-wrapper.
   - `questions`: `#custom_fields > .field, .application--questions:not(:has(#first_name)) > .field-wrapper`.
   - `voluntary` / `allVoluntary`: add `.eeoc__container .eeoc__question__wrapper` (with `:visible`
     for `voluntary`). Keep `#demographic_questions > .field`. The new-layout demographic markup is
     unseen, so add `.demographic-questions`-style selectors only if the implement-time check shows it.
2. **Caption** (`captionOf`): never use a `.visually-hidden` label or legend. Add `.upload-label`
   and `.label` as candidates, so the resume block reads "Resume/CV" and not "Attach". The rule
   about a label naming a radio or checkbox stays.
3. **Location** (`controlOf` / `fillBlock`): a combobox is `location` when it has a latitude input
   **or** its input is `#candidate-location`. Pass `latitude`/`longitude` only when they exist,
   plus `selected: .select__single-value`, so `fillLocation` gets a commit signal in both layouts.
4. **File confirmation**: use `.filename` when the block has one, otherwise the block itself. Its
   text must show the exact file name through `fillFile`'s `shows()`, so the "Accepted file types"
   text never confirms. If the implement-time check shows a dedicated name element, add it to the
   selector.
5. **Phone Country**: the "Country" block maps to `address.country` through the existing synonyms
   and fills as a combobox. A required Country with no profile value becomes a pending question,
   as other required questions do.
6. **Error message**: keep "Greenhouse form not recognized: no application fields found" for a
   form with neither layout's fields, so unknown drift still fails loudly.
7. **Implement-time live check** (read-only first): run `apply capture <url> --once` with the dummy
   profile to confirm the layout is unchanged. Then run one `apply <url> --dry-run` with the dummy
   profile to confirm the resume confirmation and location commit, and that the run ends at
   `review`. A dry run never submits, and the guard blocks Submit. The capture stays out of git.

## Files
- `src/drivers/greenhouse/form.ts`: sections, caption, location detection, file confirmation.
- `src/drivers/greenhouse/index.ts`: only if a `fillPage` tweak is needed. The error text is unchanged.
- New fixture `test/fixtures/greenhouse/job-boards.html`: the job-boards layout with synthetic
  labels. It has two `.application--questions` blocks, a bare phone `div > fieldset` with a Country
  react-select and an iti tel input, `#candidate-location` without coordinates, a file-upload
  group with visually-hidden labels, custom react-select, text and textarea questions, an
  `.eeoc__container` with a reveal, and the submit button.
- `test/fixtures/greenhouse/shims/greenhouse.js`: show the uploaded name inside the file-upload
  group (not `.filename`) for the new layout, and render `.select__single-value` for the location
  pick. The existing `data-options` / `data-places` behaviour is reused.
- New `test/fixtures/greenhouse/careers-embed.html`: a company page
  with a fixed cookie banner and `#grnhse_app > iframe#grnhse_iframe` pointing cross-origin at
  `job-boards.html`, with the posting text above the form.
- `test/integration/greenhouse.test.ts`, `test/integration/detect.test.ts`.

## Tests
- **Regression (the bug):** through the engine (`cli`), the company page with the cookie banner and
  the cross-origin `grnhse_iframe` holding the job-boards layout ends at `review` with exit 0, not
  "form not recognized". Detection reports `via: 'frame'`. No click on Submit, no POST.
- **Job-boards layout, fields:** first name, last name, email, phone, country, location, resume and
  the custom text, combobox and textarea questions are `filled`. Preferred name, cover letter and
  website are `skipped`. There are no `mismatch` statuses. Completed steps are
  `contact, location, questions, eeo`.
- **Caption/required:** the resume block's label is "Resume/CV", not "Attach". The `*` is stripped.
  Required comes from `aria-required`. The optional cover letter (`aria-required="false"`) is not
  required. The phone's hidden legend is not used as a caption.
- **Location without coordinates:** `#candidate-location` fills as a location and is verified by
  `.select__single-value`. A pick that never commits is a `mismatch`.
- **Resume confirmation:** the file name shown in the group gives `filled`. An upload whose name
  never appears is a `mismatch`. The "Accepted file types" text alone never confirms.
- **EEO (new layout):** `.eeoc__question__wrapper` questions are answered from `profile.voluntary`.
  A hidden (unrevealed) wrapper is not listed until it is revealed.
- **Unknown required question** in the new layout gives `needs-input`, then review after the answer.
- **Not recognized:** a form with neither layout's fields still throws the "not recognized" error.
- **Legacy layout:** every existing `hosted.html` test still passes unchanged.
- **Detection:** the job-boards fixture and the embed page detect as Greenhouse.
- **PII:** `npm run pii-scan` passes. The fixtures use synthetic names only, and no capture content
  is copied verbatim beyond the structural class names and ids.

## Risks
- **Upload confirmation element unknown.** Using the whole group's text is robust, because
  `shows()` needs the exact file name. A wrong signal shows as a `mismatch`, never as a silent pass.
  The live dry run in implement settles it.
- **Country picker options** may read like "United States +1". `matchOption` is fuzzy. If it does
  not match, the field is a reviewable `mismatch`, and a follow-up ticket refines it.
- **Cookie banner overlap.** The banner is on the parent page, bottom left, and the form column is
  to the right. If the live dry run shows clicks intercepted, a dry-run-safe dismissal is a
  follow-up ticket. It is not in scope.
- **Demographic questions** in the new layout are unseen. The legacy selector stays, and SRI-91's
  live QA is the final check.
- **`:has()`** needs Chromium 105 or later. Playwright's bundled Chromium is far newer.
- **Scope:** only the Greenhouse driver, its fixtures and its tests change.
