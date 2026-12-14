# SRI-80 — ATS driver kit and conservative generic driver (R48)

Builds on merged SRI-79 (shared walker: `src/engine/walker/` — `walkApplication`, `domAdapter`, `pageFill`,
button classification, `isFinalPage`, ambiguous advance → `needs-input`) and SRI-63 (mock ATS:
`test/mock-ats/server.ts`, `MOCK_ATSES`, overlay `public/mock.js`). Also uses the registry
(`drivers/registry.ts`: one directory per driver, `index.ts` default-exports an `AtsDriver`), detection
(`detect/markers/*`, `detect/index.ts`), the resolver (`resolve/ats-url.ts`), matching (`fill/match`:
exact-label `matchQuestion` → `path | answer | unknown | ambiguous`), primitives and the guard (R15).

## Decisions (taken without asking, per the stage rules)

1. **The kit wraps, it does not replace.** `defineDriver(spec, hooks)` returns an ordinary `AtsDriver`, so
   the engine, registry and guard are unchanged. Drivers not converted keep working as they are.
2. **One source for each fact.** Greenhouse's URL hosts, DOM markers, embed rules, dangerous actions and
   verification senders move into `drivers/greenhouse/spec.ts`; `detect/markers/greenhouse.ts` and the
   Greenhouse branch of `resolve/ats-url.ts` read from the spec (no duplicated patterns). Its form logic
   (`form.ts`: react-select, location, EEO reveal, job-boards layout) stays as the kit's `steps`/widget
   hooks — the kit proves the declarative part, the custom widgets stay code. `greenhouse.test.ts` and the
   multipage Greenhouse cases run unchanged.
3. **Generic is a driver named `generic`.** `AtsName` gains `'generic'` (and `state/schema.ts` `atsName`);
   `markers` becomes `Record<DetectableAts, Marker>` with `DetectableAts = Exclude<AtsName, 'generic'>`, so
   detection still only claims known ATSes. It lives in `src/drivers/generic/` (the registry finds it);
   `matches()` is always false (never chosen by URL), `confirm()` = "the page holds an application form".
4. **When generic runs.** Only as a fallback: (a) the resolver says `unsupported` for a public http(s) URL →
   target `{ ats: 'generic', jobId: <short hash of the URL>, applyUrl: url }` instead of ending the run;
   (b) `detect()` returns `unsupported` and the page (or exactly one child frame) holds an application form.
   A `mismatch` never falls back (it is a contradiction, not an unknown portal). More than one candidate
   frame → unsupported ("stopping instead of guessing").
5. **"High confidence" = exact match only (R11).** A field is filled only when `matchQuestion` returns
   `path` or `answer` **and** the control is a native text/email/tel/url/textarea, `<select>` with an
   `matchOption` hit, or a radio/checkbox group with an exact option. Everything else is left blank and
   reported: `ambiguous` match, custom widgets (combobox/listbox/date pickers), files other than the resume
   upload, and fields with no label. A required field left blank → `needs-input` listing them (the walker
   stops there). The review message lists filled and left-blank fields (labels only, never values).
6. **Stops.** Review (walker's `isFinalPage`), ambiguous advance (walker), any ambiguous match on a
   required field, and any account wall (password field / "create account" / "sign in to apply" markers from
   a shared `accountWall` table) → `blocked: account-required`, never typing a password or creating an
   account. Dangerous actions for the guard: every final/submit-class button name from `walker/buttons.ts`
   plus create-account / sign-in / send-code — so dry-run never clicks a final button, and live generic runs
   never submit either (no `submitApplication`: the candidate submits in the window).
7. **`apply new-driver <name>`** is a dev command: validates `<name>` (`^[a-z][a-z0-9-]{1,30}$`, not an
   existing driver), writes `src/drivers/<name>/{spec.ts,index.ts}`, `test/fixtures/<name>/form.html` (a
   synthetic form with the mock overlay script tag), `test/mock-ats/flows/<name>.md` stub notes,
   `test/unit/drivers/<name>.test.ts` and `test/integration/<name>.test.ts`, and prints the two remaining
   manual steps (add to `AtsName`, add a resolver pattern via the spec). Refuses to overwrite. Root is
   injectable so tests scaffold into a temp dir.
8. **`apply capture --report`**: one pass, no clicks, writes `<home>/captures/<host>/report-<ts>.json` and
   prints it: host, frame origins, form count, per-field `{ label, control, required, matched: path|answer|
   unknown|ambiguous }`, button names with their walker class, step-indicator text, account-wall seen,
   detection verdict. No values; labels and button names go through the existing `scanText` PII check with
   the profile's values and are replaced by `[redacted]` on a hit.

## Files

- `src/drivers/kit/spec.ts` — `AtsSpec` type + zod schema (`validateSpec` → readable errors): `name`, `ats`,
  `urls: { hosts, path: RegExp, target(match) }`, `markers: { selectors, embed? }`, `frames?: { allow
  embed, src patterns }`, `fields?: { label → profile path, automationId → profile path }`, `pages?: { key →
  selector }`, `buttons?: { advance?, final?, dangerous: ActionMatcher[] }`, `verificationSenders`,
  `accountWall?: selectors/text`. Hooks: `steps?`, `widgets?: Record<string, WidgetFill>`, `submit?`.
- `src/drivers/kit/match.ts` — `specMatchesUrl`, `specConfirm` (any frame), `fieldFor(spec, label|automationId)`.
- `src/drivers/kit/define.ts` — `defineDriver(spec, hooks)`; default `steps` = spec field map + walker.
- `src/drivers/kit/account-wall.ts` — shared wall markers + `findAccountWall(root)`.
- `src/drivers/greenhouse/spec.ts`, `index.ts` (now `defineDriver`), `detect/markers/greenhouse.ts`,
  `resolve/ats-url.ts` (Greenhouse hosts from the spec).
- `src/drivers/generic/{index.ts,form.ts,find.ts}` — form finder (main/child frame), conservative field scan
  + fill, walker adapter, filled/left-blank report.
- `src/engine/run.ts` — generic fallback in `resolveUrl`/`visit` (decision 4); `types.ts`, `state/schema.ts`,
  `detect/markers/index.ts` (`DetectableAts`).
- `src/scaffold/new-driver.ts` + templates; `src/cli/commands/new-driver.ts`; `cli/main.ts` (command, usage).
- `src/capture/report.ts`; `cli/commands/capture.ts` + `main.ts` (`--report` flag).
- Fixtures (synthetic only): `test/fixtures/unfamiliar/single.html` (one page, mixed controls incl. an
  ambiguous label and a custom combobox), `multi.html` (3 hash-routed pages + review summary with a Submit),
  `iframe.html` + `iframe-form.html` (host page embedding the form), `account-wall.html`, `not-a-form.html`.

## Tests (100% per-file coverage, all titles tagged `[R48]`)

- Unit `test/unit/drivers/kit/`: spec validation (good spec, each bad field, regex/selector types), URL +
  marker matching, field map lookup, `defineDriver` contract via `isDriver`; account-wall table.
- Unit `test/unit/drivers/generic/`: confidence rules (path/answer filled; ambiguous/unknown/custom
  widget left blank; required blank → needs-input), report formatting, frame choice (0/1/2 candidates).
- Unit `test/unit/scaffold/new-driver.test.ts`: scaffold into tmp → files exist, `loadDriver(name, tmp)`
  loads a valid driver, spec validates, refuses bad names / existing dirs / overwrite. CLI arg validation.
- Unit `test/unit/capture/report.test.ts`: summary shape, PII redaction of a label holding a profile value,
  no `value` keys anywhere.
- Integration `test/integration/generic-driver.test.ts` (Chromium, fixture server, real engine + guard,
  dry-run): single, multi-page and iframe fixtures each reach `review`, only high-confidence fields filled,
  ambiguous/custom ones left blank and listed; account wall → `blocked`; not-a-form → `unsupported`; final
  button never clicked (fixture click log + no POST); a known-ATS mismatch never falls back.
- Integration: existing `greenhouse.test.ts`, `multipage.test.ts`, `detect.test.ts`, `resolve` tests run
  unchanged on the converted driver; `new-driver` scaffold's generated integration test runs against its
  generated fixture in a temp copy.
- Full suite + `npm run check`.

## Implementation notes

- A required field the kit cannot fill with confidence (label used twice, custom widget, two profile values fit,
  no label) stops the walk at **review** on that page (`PageFill.stop` now allows a `review` result), with the
  field marked `mismatch: … fill it yourself`; nothing more is clicked. A required field the profile has no answer
  for asks (`needs-input`); the candidate's answer saved for that exact label wins over the synonyms next time.
- `iframe`/embed rules are the spec's `markers.embed` (what detection already uses); no separate frame-URL rule
  was needed. Spec `buttons.advance/final` thread into the walker's classifier (`ButtonRules`), spec
  `pages.review` into the DOM adapter's final check.
- `apply new-driver` writes `test/mock-ats/flows/<name>.json` as the flow stub (the mock serves a fixed ATS list;
  the stub says what to add). A scaffolded stub was checked by hand inside the repo: it typechecks, lints and its
  generated tests pass; `driver-kit.test.ts` loads one from a scratch checkout and walks its fixture to review.
- A login page as the first page is caught by the engine's own sign-in check (`blocked: login-required`) before
  the driver; the driver's wall check (`account-required`) is the mid-flow one.
- The persisted target keeps a generic URL's query (it can be what names the posting); others still drop it.

## Risks

- Moving Greenhouse URL/marker facts into the spec could change detection/resolution subtly → keep the
  exact regexes and selectors, run detect/resolve/greenhouse suites first.
- Adding `'generic'` to `AtsName` ripples through exhaustive maps (markers, metadata, mock ATS) →
  `DetectableAts` keeps those closed; typecheck finds the rest.
- Generic fallback on resolver `unsupported` widens what `apply <url>` attempts → it still needs a real
  application form on the page and never submits; job-board pages (SRI-81) still end unsupported.
- Scaffolded files must pass lint/typecheck/coverage once added to the repo; the scaffold test only
  imports them from a temp dir, so the templates are also checked by a template-compile test.
