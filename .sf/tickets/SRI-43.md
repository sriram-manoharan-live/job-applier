# SRI-43 — ATS detection from URL rules and DOM markers, including iframes

This ticket depends on SRI-35, which is merged. SRI-35 provides the fixture server with a cross-origin `{{ALT_ORIGIN}}`, plus `useFixtureServer` and `useFixtureBrowser`. It also depends on SRI-42, which is merged and provides `parseAtsUrl` in `src/resolve/ats-url.ts`. This ticket blocks SRI-45, the driver registry. Scope reference: R7. Contracts come from `src/types.ts`: `AtsName`, `AtsTarget`, and `AtsDriver.matches`/`confirm`.

## Approach

### URL rule: one source, shared with the resolver
- `src/detect/url.ts` exports `atsFromUrl(url): AtsName | undefined`, which is `parseAtsUrl(url)?.ats`. It also exports `urlMatches(ats, url): boolean`, which drivers use as `matches()`. This ticket adds no new URL patterns. They stay in `src/resolve/ats-url.ts`.

### DOM markers: `src/detect/markers/<ats>.ts`
- Each file exports one `Marker`: `{ ats, selectors: readonly string[] }`. The selectors are specific, so a generic attribute alone never matches:
  - **workday**: `[data-automation-id="jobPostingPage"]`, `[data-automation-id="applyFlowPage"]`, `[data-automation-id="jobPostingHeader"]`, `[data-automation-id="adventureButton"]`. A bare `[data-automation-id]` is never enough.
  - **greenhouse**: `form#application-form`, `#application_form`, `#grnhse_app`, `iframe#grnhse_iframe`, and the board's `#app_body` / `.application--form` application root.
  - **ashby**: `.ashby-job-posting-brief-list`, `.ashby-application-form-container`, `[class*="ashby-job-posting-"]`, and `#root` with `ashby-` children.
  - **jobvite**: `.jv-page`, `.jv-careersite`, `form.jv-form`, `[class^="jv-"]` combined with `.jv-page-content`. The aim is several real `jv-` roots, not any `jv-` class.
- `src/detect/markers/index.ts` exports `markers: Record<AtsName, Marker>`. It also exports `frameHasMarker(frame, marker)`, which runs `frame.locator(selectors.join(',')).count() > 0`. This uses only Playwright locators, so all the code runs in Node and stays coverage-measurable without page-scripts. A frame that detaches or navigates mid-check counts as no marker: the error is caught and only frame-gone errors are swallowed. The file also exports `confirmAts(page, ats)`, which is true if any frame has that ATS's marker. Each driver's `confirm()` will be `(page) => confirmAts(page, '<ats>')`, so the marker files are the single source of truth.

### Detector: `src/detect/index.ts`
- `detect(page, { expected?: AtsTarget, timeoutMs = 10_000, pollMs = 250 }): Promise<DetectResult>`:
  ```ts
  type DetectResult =
    | { kind: 'detected'; ats: AtsName; via: 'page' | 'frame'; frameUrl?: string }
    | { kind: 'mismatch'; urlAts?: AtsName; domAts: AtsName[]; detail: string }
    | { kind: 'unsupported'; detail: string };
  ```
- The URL rule takes `atsFromUrl(page.url())` first and falls back to `expected?.ats`, the resolver's target.
- Wait for `domcontentloaded`, then poll every frame until the deadline. `page.frames()` returns a flat list that includes nested and cross-origin out-of-process iframes, with the main frame first. Each pass records which ATSes have a marker and in which frame. SPA roots (Ashby, Workday) render after load, hence the poll. Return as soon as the result is decisive:
  - If the URL names an ATS and that ATS's marker is found, return `detected`. `via` is `page` when the marker is in the main frame, otherwise `frame` with `frameUrl`.
  - If the URL names an ATS and only other ATS markers are found, return `mismatch`. Keep polling until the deadline in case the expected root renders later, and only then return the mismatch. The detail reads, for example: `URL is a Greenhouse job (job-boards.greenhouse.io) but the page shows Ashby markers; stopping instead of guessing. Check the link or report the page.`
  - If there is no URL rule and exactly one ATS has markers, return `detected`. This covers the embedded Greenhouse/Jobvite iframe on a third-party page, which arrives with `via: 'frame'`.
  - If there is no URL rule and two or more different ATSes have markers, return `mismatch` with no `urlAts` and an ambiguity detail.
  - If no marker exists at the deadline, return `unsupported`. The detail names the URL's ATS when there was one.
- The detector stays pure. It never navigates and never clicks. Mapping the result to an outcome or exit code belongs to the SRI-45 pipeline: mismatch maps to `error` (1) with the detail, and unsupported maps to 30. The CLI `detect` command stays `notImplemented` until a browser launcher exists (SRI-40/45). This is noted in the PR.

## Fixtures (sanitized, minimal; drivers extend them later)
`test/fixtures/detect/`:
- `workday.html`, `greenhouse.html`, `ashby.html`, `jobvite.html` each hold the marker roots plus one labelled field, with no real company data. `ashby.html` and `workday.html` insert their marker root from a tiny inline script after `DOMContentLoaded` and a `setTimeout`, which exercises the poll.
- `third-party-greenhouse.html` is an employer-style page whose host document has no ATS markers at all, not even `#grnhse_app`, so the test proves the frame is what got detected. It contains only `<iframe src="{{ALT_ORIGIN}}/detect/greenhouse.html">` inside neutral divs.
- `third-party-jobvite.html` is the same idea, embedding `{{ALT_ORIGIN}}/detect/jobvite.html`.
- `nested-frame.html` holds a frame that itself contains the Jobvite frame, which checks nested frames.
- `plain.html` has no ATS markers.
- Workday-like noise is covered in a unit test: an element with an unrelated `data-automation-id` must not match.

## Tests
- **Integration**, `test/integration/detect.test.ts`, runs in Chromium through `useFixtureServer` and `useFixtureBrowser`. Real ATS URLs are served offline with `context.route()`, which fulfills `https://job-boards.greenhouse.io/acme/jobs/123`, `https://jobs.ashbyhq.com/acme/<uuid>/application`, `https://jobs.jobvite.com/acme/job/oAbc1/apply` and `https://acme.wd5.myworkdayjobs.com/en-US/External/job/X_R1/apply` with the matching fixture body. Every other non-loopback request is aborted, so the tests stay fully offline. The cases:
  - **AC1**: each of the four fixtures is `detected` as its ATS with `via: 'page'`. Ashby and Workday pass with late-rendered roots.
  - **AC2**: `third-party-greenhouse.html` and `third-party-jobvite.html`, served from the primary origin with the frame on the alt origin, return `detected` with `via: 'frame'` and a `frameUrl` on the alt origin. The test asserts that the origins differ. The nested frame variant is detected too.
  - **AC3**: a Greenhouse URL fulfilled with `ashby.html` returns `mismatch`, `urlAts: 'greenhouse'`, `domAts: ['ashby']`, and a detail that mentions both names.
  - `plain.html` returns `unsupported` with a short timeout. A Greenhouse URL with no markers is also `unsupported`. `confirmAts` returns true or false per fixture.
- **Unit**, `test/unit/detect/*.test.ts`, uses fake `Page`/`Frame` objects (`url`, `frames`, `mainFrame`, `locator().count`, `waitForLoadState`) and an injected clock or small `pollMs`. These cover branches the browser cases can't hit cheaply: a frame that throws on detach is skipped, a non-detach error is rethrown, two ATSes without a URL rule return the ambiguous `mismatch`, the `expected` fallback applies when the page URL has no rule, an expected marker that appears after a wrong one wins, the deadline is reached, `urlMatches`/`atsFromUrl`, and the marker table has one entry per `AtsName`.
- **AC4**: `npm run check` runs typecheck, lint and coverage with the 100% per-file threshold over `src/detect/**`. `test/unit/pii-scan.test.ts` and `npm run pii-scan` must pass with the new fixtures staged.

## Files
- New: `src/detect/index.ts`, `src/detect/url.ts`, `src/detect/markers/{index,workday,greenhouse,ashby,jobvite}.ts`, `test/fixtures/detect/*.html`, `test/integration/detect.test.ts`, `test/unit/detect/detect.test.ts`, `test/unit/detect/markers.test.ts`.
- Removed: `src/detect/.gitkeep`.
- Unchanged: the resolver, the CLI and `src/types.ts`. `DetectResult` lives in `src/detect`, and no shared contract changes.

## Risks
- **Marker drift and false positives.** Real ATS markup changes, and generic attributes collide: Workday's `data-automation-id` and `jv-`-prefixed classes are examples. Keep the selectors specific, keep them in one file per ATS, and add a negative test per ATS. The driver tickets refine the markers against real captures (R30).
- **Late SPA render and flakiness.** Bounded polling with an injectable timeout, no fixed sleeps. Unsupported cases use a short timeout so the suite stays fast.
- **Cross-origin and detached frames.** Use Playwright `Frame` locators, which work on out-of-process iframes, and tolerate frames that detach mid-poll.
- **Mismatch timing.** A wrong marker that shows before the right one, such as a host page's `#grnhse_app` wrapping, must not fail early. That is why mismatch is only decided at the deadline when a URL rule exists.
- **Offline tests.** Route-fulfill the ATS URLs and abort all other external requests, so no test touches a real ATS.
- **Coverage.** All the logic runs in Node through locators, with no `evaluate` page-scripts, so the 100% per-file gate is reachable. Unit fakes cover the error branches.

## Implementation notes (deviations)
- Greenhouse `#grnhse_app` / `iframe#grnhse_iframe` are `embed` markers. An application in a child frame wins over the host page, so `via: 'frame'` names where the form is. After the advisor review, an embed slot alone is never "detected": at the deadline it is `unsupported` with a "form never loaded" detail, and it neither counts toward ambiguity nor makes `confirmAts` true.

## Advisor review (Opus)
Applied:
- `detected` results carry the live `frame` (the printer must omit it), so SRI-45 does not re-find the frame by URL.
- Embed-only verdicts and `confirmAts`, as described above.
- The mismatch message names the resolved target's host when the rule came from `expected`.
- `waitForLoadState` is bounded by `timeoutMs`. On timeout it still scans once; other errors are rethrown.
- `confirmAts` documents that it checks once and is only meaningful after `detect()`.

Declined:
- Workday `/apply` landing and sign-in markers: these need a real capture. They belong to the Workday driver ticket.
- An extra scan after a main-frame navigation at the deadline: a rare edge case, and the current `unsupported` verdict is safe.
- Combining all markers into one locator per frame: a performance change with no measured need yet.
- Extra integration negatives (late-correct root, a frame detaching mid-poll): unit tests already cover them.
- Marker type lives in `src/detect/markers/types.ts`. Extra fixture `grnhse-embed.html`.
- The `#app_body` / bare `.application--form` selectors were dropped as too generic.

## Code review
- Applied: `timeoutMs: 0` no longer means an unbounded Playwright load wait (clamped to 1 ms); the deadline is checked after each scan and the poll sleep is capped at the time left; the frame-gone check matches only Playwright's frame-detached / context-destroyed messages; verdict details say "The link points to a X job" (true whether the rule came from the page URL or the resolver's target); Jobvite no longer matches a bare `.jv-page-content` (negative added to `plain.html`).
- Declined: making `frame` non-serializable or splitting it out of `DetectResult`. Nothing prints the result yet; SRI-45's JSON printer must omit `frame` (documented on the type).

## Adversarial review (Codex)
All five medium findings applied: a child frame's own ATS URL must agree with its markers; a page that is itself the job is filled in place, and two application frames stop with an explanation; Jobvite's `.jv-careersite` is only an embed slot; a scan that spans a navigation is discarded; a frame query that never settles is bounded.

Second pass (the one allowed re-run), all five applied and not re-reviewed: a child frame naming another job (ID, board or tenant) is a mismatch; any navigation of the main or an evidence frame during a scan discards it; an iframe no longer hides a mismatch on the job page; the scan floor is one poll interval; `confirmAts` queries frames in parallel with a time bound.
