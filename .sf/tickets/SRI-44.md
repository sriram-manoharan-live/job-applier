# SRI-44 field primitives plan

Build `src/fill/primitives/` (scope R10) on the merged SRI-40 guard (`createActionGuard`,
`GuardStop`), SRI-36 `matchOption`, the `FieldStatus` type in `src/types.ts`, and the SRI-35
fixture server, Chromium harness and generic form (`test/fixtures/generic/form.html` + shims).

## Approach

- **Context.** Every primitive takes `FillContext { guard, step, logger? }` (the guard is the
  function `createActionGuard` returns) plus a field spec `{ key, locator(s), value }` and returns
  `Promise<FieldStatus>`. Primitives never throw for ordinary fill failures: they return
  `mismatch`/`skipped` with a `reason` that never contains the value (FieldStatus contract).
  `GuardStop` is rethrown: a dangerous click is a run-level stop, not a field outcome.
- **Text entry.** `locator.fill()` (text, textarea, split-date halves) and `clear()` +
  `pressSequentially()` for autocomplete/combobox search inputs, so the shim's input/change events
  fire. Never assign `.value` (a lint-style unit test greps `src/fill/primitives` for `.value =`).
  Text entry is not a click, so it does not go through the guard; every click (open popup, choose
  option, radio, checkbox, attach) and every `selectOption`/`setChecked` goes through the guard.
  Never press Enter through the guard in an input inside a form (the guard classifies it submit):
  options are chosen by clicking.
- **Options.** Read the visible option labels (`[role=option]` inside the controlled listbox, or
  native `<option>` text, or radio labels), call `matchOption(value, labels, settings)`;
  `ambiguous` → `skipped` "ambiguous option (n candidates)"; `none` → `skipped` "no matching
  option". Nothing is clicked in either case. Async listboxes (Workday prompt renders after 100 ms)
  wait for options to appear, bounded by a timeout → `skipped` "no options".
- **Read-back.** After acting, read the committed state from the DOM, not from what was typed:
  input/textarea `inputValue()`, select's selected option label, radio/checkbox `isChecked()`,
  combobox input value after blur, Workday pill text, multiselect chip labels, split date both
  halves, location input + hidden lat/long non-empty, file input `files[0].name` plus an optional
  confirmation locator (the fixture's `#resume-name`). Equal (whitespace-normalised) → `filled`,
  else `mismatch` "read-back differs".

## Files

- `src/fill/primitives/types.ts` — `FillContext`, per-primitive spec types.
- `src/fill/primitives/status.ts` — `filled/mismatch/skipped` builders, `normalize`, shared
  `chooseOption(listbox, value)` (read labels → matchOption → guarded click).
- `src/fill/primitives/text.ts` — text + textarea.
- `src/fill/primitives/select.ts` — native select (match on option labels, guarded
  `selectOption` by index-derived value).
- `src/fill/primitives/combobox.ts` — react-select style combobox and Workday prompt popup
  (button opens popup, type into search, click option, read pill).
- `src/fill/primitives/multiselect.ts` — searchable multiselect: per value type, choose, read chips;
  already-selected values are not re-added.
- `src/fill/primitives/choice.ts` — radio group (match labels in a group) and checkbox
  (guarded `setChecked`).
- `src/fill/primitives/date.ts` — split MM/YYYY from `YYYY-MM` / `MM/YYYY` input; invalid input →
  `skipped`.
- `src/fill/primitives/location.ts` — type, choose a suggestion via matchOption, verify the visible
  input and that the hidden lat/long inputs were populated by the shim (empty → `mismatch`).
- `src/fill/primitives/file.ts` — `setInputFiles` on the hidden `input[type=file]` (no click, so
  no OS dialog), read back the file name and the confirmation element.
- `src/fill/primitives/index.ts` — barrel.

## Tests

- `test/integration/fill-primitives.test.ts` (Chromium, generic form): each primitive fills its
  fixture control and reads back `filled`, and the fixture model (`window.__fixture.model`) agrees —
  proves framework events fired. Location: hidden `#latitude/#longitude` populated. File: synthetic
  PDF buffer (`%PDF-1.4…`, built in the test, no file on disk) attached via hidden `#resume`, server
  accepts upload, `#resume-name` shows it. Ambiguous option (e.g. multiselect value matching two
  labels via a fixture/test option list) → `skipped` and the model is unchanged and no option was
  clicked. No-match → `skipped`. Dry-run guard: `fixture.clicks` stays empty.
- **Mismatch.** New fixture `test/fixtures/generic/rejecting.html` reusing `model.js`, with small
  shims that reject values: a text input that truncates/clears on input, a select that reverts its
  value on change, a combobox that never commits a pick, a checkbox that unchecks itself, a
  location widget that sets no coordinates, a file input that clears itself. Each yields `mismatch`.
- Unit tests (`test/unit/fill/primitives/*.test.ts`) for pure helpers (date parsing, normalisation,
  status builders, the no-`.value =` source check) and for error branches hard to reach in Chromium
  (timeouts, GuardStop rethrow), using fake locators where needed, to reach the 100% per-file gate.

## Risks

- Guard overhead (trial click + reclassify) per option click: keep timeouts modest; acceptable.
- Guard refuses targets containing nested controls; click the `[role=option]` element itself.
- Option text in `matchOption` is canonical-keyed; fixture labels like "Spanish"/"Springfield"
  must produce unique matches — ambiguity test must construct a genuinely ambiguous value.
- Coverage of every branch in Chromium-driven code is the costliest part; budget unit fakes.
- Existing `generic-form.test.ts` must keep passing; `form.html` is not changed (new fixture page
  instead), and the PII scan applies to the new fixture (synthetic data only).
