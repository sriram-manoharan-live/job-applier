# SRI-55 — Workday Application Questions, Voluntary Disclosures, Self Identify (CC-305) and Review

Builds on merged SRI-52 (`src/drivers/workday/`: directory step registry, `walk` navigator with
validation-after-Next, `widgets.ts` — `fillPrompt`, `fillDropdown`, `dropdownOptions`, `fillChoice`, `fillCheck`,
`fillDate`; `my-information.ts` as the model step; `test/fixtures/workday/{apply.html,shims/workday.js,steps/*.html}`
with `?step=` etc.). Reuses SRI-36 `matchQuestion`/`matchOption` (decline class already folds "Decline to
self-identify" ⇄ "I don't wish to answer" …), SRI-44 primitives, SRI-47 needs-input/`apply resume`. The navigator
already treats `review` as terminal and the driver's `dangerousActions` already classify the footer "Submit" as
`submit`. SRI-54 (My Experience) runs in parallel and also touches the shim: keep shim edits additive and small.

## Approach

### Shared field helpers — `src/drivers/workday/fields.ts` (new, outside `steps/` so the registry ignores it)

Lift from `my-information.ts` (which then imports them; behaviour unchanged): `answerFor(label, profile)`,
`describeField(container, fallbackLabel)` (page label/legend, `*`/`aria-required` → required). Add:
- `controlOf(container)` → `'dropdown' | 'prompt' | 'radio' | 'checkbox' | 'checkboxes' | 'textarea' | 'text' |
  'date' | 'unsupported'`, read from the container's DOM (button `aria-haspopup=listbox` → dropdown, `selectedItem`
  pill → prompt, radios, one/many checkboxes, `dateSectionMonth-input`, textarea, text input).
- `fillControl(ctx, kind, container, key, value)` dispatching to the widgets/primitives (`checkboxes` = choose the
  one option matching the value via `matchOption`, then `fillCheckbox` it; `textarea`/`text` → `fillText`).
- `optionsOf(ctx, kind, container)` for PendingQuestion options (dropdown/prompt via `dropdownOptions`/
  `promptOptions`, radio/checkbox labels from the DOM).
- `pending(label, kind, options)` → `PendingQuestion` with key `normalizeQuestionKey(label)`.

### `steps/application-questions.ts` (order 3, marker `applyFlowPrimaryQuestionsPage`)
Workday's questionnaire has tenant-specific questions, so no fixed map: iterate every `formField-*` container inside
the marker; label via `describeField`; value via `answerFor` (R11 synonyms + `profile.answers`). Value present →
`fillControl` (field key = normalized label, `label` = page text). No value: optional → omitted; required →
collected as `PendingQuestion` (type text/textarea/select/radio/checkbox, options read from the widget). Any pending →
`{ questions }` (all at once, so one resume answers them all); required `unsupported` control → `mismatch`
("required control not supported"), never guessed. Ambiguous matcher result → treated as unknown (asks).

### `steps/voluntary-disclosures.ts` (order 4, marker `applyFlowVoluntaryDisclosuresPage`)
Fixed map keyed by `data-automation-id` with ARIA label fallback, value from an explicit profile path (labels on
this page vary — "Please select the ethnicity which…" — so the page label only decorates `FieldStatus.label`;
a saved `profile.answers` entry for the page's label still wins via `answerFor`):
- `gender` → `voluntary.gender`, `ethnicityDropdown` (or `ethnicityMultiselect` checkboxes) → `voluntary.race`,
  `hispanicOrLatino` → `voluntary.hispanicLatino`, `veteranStatus` → `voluntary.veteran`; each skipped if absent.
- Workday decline wordings the shared table lacks ("Not Declared", "I do not wish to self-identify" for veteran,
  "I don't wish to answer") and the veteran yes/no phrasings ("I am not a protected veteran", "I identify as one or
  more of the classifications of protected veteran") are handled by a **step-local** `adaptChoice` that, when
  `matchOption` finds nothing and the profile value is in the decline class (or a plain yes/no), picks the single
  option matching a local pattern list. Ticket says edit only step/fixture files, so no change to
  `option-classes.json`; ambiguous/none still skips (never a guess).
- Terms checkbox `agreementCheckbox`: ticked only when the profile holds an answer for its label (true); otherwise,
  being required, it becomes a needs-input question (type checkbox). Decision: consent is the candidate's to give,
  asked once and then stored in `profile.answers` by SRI-47.

### `steps/self-identify.ts` (order 5, marker `applyFlowSelfIdentifyPage`) — CC-305 [43]
- Name (`name`) → `${profile.firstName} ${profile.lastName}` via `fillText`.
- Date (`dateSignedOn` with `dateSectionMonth/Day/Year-input`): today in local time (`MM`,`DD`,`YYYY`) via three
  `fillText`s (fillSplitDate has no day part); left alone if the page already shows today's date. Clock injectable
  through a module-level `now` for tests.
- Disability choice: CC-305's three checkboxes/radios ("Yes, I have a disability (or previously had a disability)",
  "No, I do not have a disability and have not had one in the past", "I do not want to answer"). Value
  `voluntary.disability`: matched with `matchOption` (decline class covers "I do not want to answer"); else a local
  rule maps yes/no (boolean class) to the option starting "Yes," / "No,". Checkbox variant: tick the matched one,
  untick others. Optional language dropdown ignored.

### `steps/review.ts` (order 6, terminal)
Replace the stub with a real terminal step (marker `applyFlowReviewPage`, selectors `{ submit: common.next }`);
`fill` rejects ("the review step is never filled") because the navigator never calls it. The stop is the navigator's
`terminal` branch in both modes; Submit stays guarded as `submit` by `dangerousActions` (never clicked by the driver).

### Fixtures (synthetic only)
- `steps/application-questions.html`: required dropdown ("Are you legally authorized to work in the United States?"
  → synonym path), required radio ("Will you now or in the future require sponsorship…"), optional textarea, and a
  required tenant question absent from the profile (e.g. "Are you at least 18 years of age?" — kept out of the base
  test profile's answers to produce exit 10 where needed); a `?quiz=extra` style switch is not needed — tests vary the
  profile instead.
- `steps/voluntary-disclosures.html`: gender, ethnicity, Hispanic/Latino and veteran dropdowns with Workday's real
  wordings incl. decline variants, required terms checkbox.
- `steps/self-identify.html`: name, split date (month/day/year), disability checkboxes with CC-305 texts.
- `steps/review.html`: a short summary; footer already reads "Submit" and records `fixture.clicks: 'submit'`.
- `shims/workday.js`: add `textarea` and `checkboxes` (single-choice checkbox group) wires and a `date` day part,
  additive only. `data-widget` attributes drive validation as today.

## Tests (100% per-file coverage)

- `test/integration/workday-questions.test.ts` (Chromium, fixture server, real guard):
  - AC1: `apply.html?step=application-questions` with a full synthetic profile + answers → yields `filled` for
    application-questions, voluntary-disclosures, self-identify, then `review` at `review`; model holds expected
    values; `fixture.clicks` ends with three `next` and no `submit`.
  - AC2: unknown required question → `needs-input` at application-questions with type/options, no Next clicked.
    Engine: `main([...?step=application-questions])` → exit 10, `step: application-questions`; save the answer
    (`saveAnswer`), run `apply resume` through the registry → continues at application-questions and reaches
    `review` (exit 0). Extends the `workday-engine.test.ts` harness (resolve/detect injected, real `loadDriver`).
  - AC3: voluntary/CC-305 from `profile.voluntary`: explicit values, decline variants ("Decline to self-identify" →
    "I don't wish to answer"/"I do not wish to self-identify"/"Not Declared"/"I do not want to answer"), disability
    yes/no → CC-305 long options; ambiguous/unknown value → skipped; terms without an answer → needs-input.
  - AC4: Review reached in dry-run and in `mode: 'live'` with a real guard → `review`, no `submit` click; and a
    direct guarded click of the Submit button in dry-run throws `GuardStop('submit')`.
  - Shared helpers: each control kind fill + options, unsupported required → mismatch, optional unknown omitted.
- Unit: `adaptChoice` / CC-305 mapping tables, date formatting with injected clock, review step `fill` rejects,
  `steps.test.ts` updated (stubs now only `account`, `my-experience` unless SRI-54 lands first).
- Update `workday-engine.test.ts` / `workday-driver.test.ts` expectations that assumed these stubs throw (none
  today beyond my-experience; check after `sync_main`).
- PII scan passes over the new fixtures; `npm run check`.

## Risks

- **Automation ids unverified** (`ethnicityDropdown`, `veteranStatus`, `agreementCheckbox`, `dateSignedOn`,
  `applyFlowSelfIdentifyPage` …): ARIA/label fallbacks, generic container walking for questions; confirm in live QA.
- **Parallel SRI-54** edits `shims/workday.js` and maybe `steps.test.ts`: additive changes, resolve at sync_main.
- **Matcher scope**: decline/veteran wordings handled locally instead of in `option-classes.json` per the ticket's
  "edit only the step files"; a follow-up can move them into the shared table.
- **Terms consent** asks once instead of auto-ticking — documented in the PR.
- **Sensitive data** (R: CPRA/GDPR): voluntary values must not appear in logs or PendingQuestion results beyond the
  page's option text; FieldStatus carries labels, not values.
