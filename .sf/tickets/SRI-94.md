# SRI-94 — Jobvite: driver finds no fields on the Opentrons company-site apply page

## Problem
The live dry run on `https://jobs.jobvite.com/opentrons/job/ohFaBfwr/apply` redirects to the
company site `opentrons.com/about/jobs?p=job/ohFaBfwr/apply&nl=1`. Jobvite's careersite script
puts the hosted apply page in `iframe.jv-careersite-iframe`. Detection found that frame, but
`fillPage` then failed with "The Jobvite application form has no fields to fill" (exit 1). The
expected result is `review`.

## Root cause (from a read-only look at the live DOM during plan: no clicks, no typing)
The driver's selectors were never checked against real Jobvite markup. The fixtures use made-up
markup (`form.jv-form`, `.jv-field`, `.jv-required`, `.jv-file-name`). On the real page:

| What | Driver expects | Live Jobvite markup |
| --- | --- | --- |
| application form | `form.jv-form` | `<form name="scopeData.applyForm" novalidate>`, with **no** `jv-form` class |
| `form.jv-form` | the form | two small "Type or paste your Resume/Cover Letter here" paste forms, with no fields. They matched, so the form was "found" and was empty |
| question wrapper | `.jv-field` | `div.jv-form-field` (containing `.jv-form-field-input` / `-select` / `-radio` / `-textarea`; headings, `hr` and `p` wrappers have no control) |
| label | `legend, label` | `label.jv-form-field-label`; a radio group uses `fieldset.jv-input-group > legend.jv-form-field-legend`, and its options are `label.jv-input-group-row` around the `input` |
| required | `.jv-required` | `span.jv-required-label` (`*`), plus `required` / `aria-required="true"` on the control |
| select placeholder | `option[value=""]` | `option[value=""]` "Select an option..."; other values look like `string:AK` (labels used, which is fine) |
| resume upload | `input[type=file]` inside a field | **Not in the form.** `#attachResume` has `h3#jv-resume-header` "Add Resume*" and a "Select" `button[aria-haspopup][aria-required=true]`. The hidden `input#file-input-N[type=file]` (1px, clipped) sits in `div#attachmentDropdown.jv-add-attachment` (`ng-hide`) appended to `<body>`: one for the resume, one for "Add Cover Letter" under `.jv-additional-files`. After an upload the file is listed in `#attachResume ul.jv-file-list` |
| steps | — | `div.jv-apply-step` with a "Next →" `button[type=button]`; "Submit Application" is a `type=submit` button that is `ng-hide` until the last step |
| EEO | `.jv-eeo` | none on step 1; a later step may have a voluntary block (check during the capture) |

The OneTrust cookie banner sits on the **parent** page (opentrons.com), not in the Jobvite frame.

## Approach
1. **Capture.** During implement, run `apply capture <url> --once` with the dummy profile
   (read-only, sanitized, never clicks or types) to get the step-1 DOM of the frame. Reaching later
   steps is not required; step 1 is enough for the AC. If a later step can be seen without filling,
   note its markup too. The capture output stays out of git; it is the source for the fixture.
2. **Selectors** (`src/drivers/jobvite/selectors.ts`), refreshed to the live markup:
   - `form`: `form:has(.jv-form-field)`. This is the form that holds questions, so the paste forms
     never match it.
   - `field: '.jv-form-field'`, `label: '.jv-form-field-label, .jv-form-field-legend'`
     (a radio option's `label.jv-input-group-row` is not a caption);
   - `required`: add `.jv-required-label`;
   - `voluntary`: keep the ancestor check, matching `jv-eeo` **or** a section whose heading says
     voluntary/self-identification. Confirm against the capture if the page shows one, otherwise
     keep the current class plus a heading check.
   - resume: `resumeSection: '#attachResume'`, `resumeHeader: '#jv-resume-header'`,
     `fileInputs: '.jv-add-attachment input[type="file"]'`, `fileList: '.jv-file-list'`.
3. **Resume upload** (`form.ts` / `index.ts`): a synthetic `file` field read from `#attachResume`.
   Its label is the header text without `*`; it is required when the button has
   `aria-required="true"`. The input is set directly with `setInputFiles` on the hidden input (no
   click, no dropdown). To pick the right input, use the dropdown that belongs to the resume, in
   DOM order: the first attachment dropdown is the resume's and the second is the cover letter's.
   Confirm that in the capture. If the capture shows a closer link (an id or a scope attribute),
   use that instead. Confirmation: `#attachResume .jv-file-list` shows the file name. The cover
   letter stays unfilled (no source), as it is today.
4. **Detection marker** (`src/detect/markers/jobvite.ts`): use `form:has(.jv-form-field)` as the
   page marker. Keep `.jv-careersite` as the embed marker and add `iframe.jv-careersite-iframe`.
5. **Fixtures**: rewrite `test/fixtures/jobvite/apply.html` (and `shims/form.js`) to the captured
   shape, with synthetic labels and values only:
   - the main `form[name=…]`, plus the two paste forms with class `jv-form`;
   - `.jv-form-field` wrappers, including heading, `hr` and `p` ones;
   - a fieldset/legend radio group;
   - `#attachResume` and a body-level `#attachmentDropdown` with hidden file inputs;
   - the Next and hidden Submit buttons.

   Keep its test switches (`?unknown`, `?notes`, the sponsorship follow-up, and an EEO block).
   - The shim adds `li` with the file name to `.jv-file-list` on change.
   - Update `test/fixtures/multipage/jobvite.html`, `shims/jobvite.js` and
     `detect/jobvite*.html` to the same class names so the walker and detection tests still model
     Jobvite.
   - Make `embed.html` / `iframe.js` give the iframe the `jv-careersite-iframe` class, and add a
     OneTrust-style cookie banner to the parent page.
6. **Radios**: the live inputs are inside `label.jv-input-group-row`, next to an `<i role=radio>`
   icon. If the capture shows the input hidden (opacity 0 or clipped), the guard's `check` on the
   input fails actionability. Then check through its label. This is a guard action, so it is not a
   submit and stays allowed in dry run. Test it in the fixture with the same CSS.

## Files
- `src/drivers/jobvite/selectors.ts`, `form.ts`, `index.ts`
- `src/detect/markers/jobvite.ts`
- `test/fixtures/jobvite/apply.html`, `shims/form.js`, `embed.html`, `iframe.js`
- `test/fixtures/multipage/jobvite.html`, `shims/jobvite.js`, `test/fixtures/detect/jobvite*.html`
- `test/unit/drivers/jobvite.test.ts`, `test/integration/jobvite.test.ts`,
  `test/integration/multipage.test.ts`, `test/integration/detect.test.ts`

## Tests
- **Regression (the bug):** the embed fixture has the company page, a cookie banner, the
  `jv-careersite-iframe` and the live-shaped form with the two field-less `form.jv-form` paste
  forms. The dry run fills the fields and ends at `review`, not "no fields to fill".
- **Unit/integration, selectors:**
  - `readFields` on the live-shaped fixture returns the labelled text, select, radio (legend) and
    textarea questions;
  - heading, `hr` and `p` wrappers are skipped;
  - `*` is stripped and required is set from `.jv-required-label` / `aria-required`;
  - select options exclude the "Select an option..." placeholder.
- **Resume:**
  - the hidden resume input gets the file and `.jv-file-list` shows it, so the status is `filled`;
  - the cover-letter input is untouched and `skipped`;
  - an upload whose name never appears is a `mismatch`;
  - no click on the "Select" dropdown is recorded.
- **Detection:** the hosted page and the careersite embed (with the iframe class) detect as Jobvite.
  A page with only `form.jv-form` paste forms and no `.jv-form-field` is not an application.
- **Guard:** the hidden `type=submit` "Submit Application" is never clicked, and the fixture server
  sees no POST. The multi-step walker still advances via "Next →".
- **Existing behaviour carried over:** follow-up question, unknown required question → `needs-input`,
  voluntary block not asked, resume run.
- **PII:** `npm run pii-scan` passes on the new fixtures, which use synthetic names and no data
  from the capture.

## Risks
- **File-input pairing by DOM order** could break if Jobvite reorders the dropdowns. Mitigation:
  prefer a structural link if the capture shows one, and assert the confirmation in
  `#attachResume`. A wrong input gives a `mismatch`, never a silent pass.
- **Upload in dry run** sends the dummy resume to Jobvite's parser. That is the same as every other
  driver's dry run, and nothing is submitted. During implement, live checks use only the dummy
  profile and `capture` (no fill), so no data leaves.
- **Later steps** (questions or EEO pages after "Next") were not seen live, because reaching them
  needs filled required fields. The walker handles further pages with the same selectors.
  SRI-91's live QA is the final check.
- **The cookie banner** is on the parent page, and Playwright acts on frame elements directly. The
  banner only matters if it covers a radio label when checking through the label. Mitigation:
  scroll into view, which the guard already does. If it is still intercepted, a dry-run-safe
  dismissal ("Reject All") would be a follow-up ticket, not part of this one.
- **Scope:** only the Jobvite driver, its marker and its fixtures change.
