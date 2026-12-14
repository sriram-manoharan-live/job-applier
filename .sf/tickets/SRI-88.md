# SRI-88 — SmartRecruiters driver (jobs.smartrecruiters.com, oneclick apply) [R49]

Builds on SRI-80 (driver kit: `drivers/kit/{spec,define,conservative}.ts`, `specMarker`, `specTarget`,
`apply new-driver`, `apply capture --report`), SRI-79 (walker: `walkApplication`, `pageFill`, button classes,
`isFinalPage`), SRI-63 (mock ATS: `MOCK_ATSES`, `public/mock.js` overlay, `/__mock/flow` + code mail),
SRI-56 (Workday account rule) and the metadata providers (`metadata/index.ts`).

## Decisions (taken without asking, per the stage rules)

1. **Kit driver with a `steps` hook.** `src/drivers/smartrecruiters/spec.ts` holds URL rules, markers, button
   rules, dangerous actions, senders and account-wall selectors; `index.ts` is `defineDriver(spec, { steps,
   confirm, submitApplication })`. The oneclick UI is an Angular SPA whose inputs can sit inside open shadow
   roots (`spl-*` / `oc-*` components), which the kit's `readFields` page script does not pierce, so the driver
   scans with Playwright locators (which pierce open shadow DOM) like the Ashby driver, and reuses the kit's
   `conservativeFill` plan rules (exact match only, R11) where the controls are native.
2. **URL rules** (resolver + detector read the spec; no duplicate patterns):
   - `jobs.smartrecruiters.com/<Company>/<postingId>[-slug]` → `{ ats: 'smartrecruiters', boardToken: Company,
     jobId: postingId, applyUrl: https://jobs.smartrecruiters.com/oneclick-ui/company/<Company>/publication/<uuid?>… }`.
     Because the oneclick URL needs the publication UUID that the posting page holds, `applyUrl` is the posting
     page itself and a `start` step clicks the page's "I'm interested" / "Apply" link (a safe, advance-class
     control, never a final one).
   - `jobs.smartrecruiters.com/oneclick-ui/company/<Company>/publication/<uuid>` (direct apply URL) and
     `jobs.smartrecruiters.com/ni/<Company>/<uuid>`.
   - `careers.smartrecruiters.com/<Company>/...` posting paths and `<company>.smartrecruiters.com` careers
     subdomains (`hosts` stays an exact list for the known shared hosts; subdomains use a `matches` hook that
     accepts `^[a-z0-9-]+\.smartrecruiters\.com$` minus `api.`/`www.`).
   - `jobId` is validated (`^\d{6,20}$` for postings, UUID for publications); anything else → not ours.
   `AtsName`/`DetectableAts` gain `'smartrecruiters'`; `state/schema.ts` `atsName` too.
3. **DOM markers**: the oneclick root (`oc-oneclick-form`, `[data-test="oneclick-form"]`-style selectors taken
   from the captured fixture), the posting page's apply button (`a[href*="oneclick-ui"]`); embed: employer
   career pages that iframe `jobs.smartrecruiters.com`. Exact selectors fixed from the real capture.
4. **Profile import is skipped.** The first page offers "Import from LinkedIn/Indeed/SmartProfile/resume": the
   driver never clicks those (they open third-party sign-ins or upload); they are `sign-in`-class dangerous
   actions in the spec. The resume is uploaded only through the form's own resume field.
5. **Privacy consent is the candidate's call (R49), remembered per company.** The consent checkbox(es) are
   never ticked from synonyms. The driver yields `needs-input` with key
   `smartrecruiters consent <company>` (normalized) and the checkbox's label; the answer saved by the normal
   answers flow is reused for the same company next time and never for another company. A "no" leaves it
   unticked and stops at review with the field marked (the candidate decides).
6. **Screening questions** go through the existing matcher (`fill/match`): exact/saved answers filled, unknown
   required → `needs-input`, ambiguous/custom widget → left blank and the walk stops at review (kit rule).
7. **Not account-based.** SmartRecruiters oneclick apply is guest apply: dry-run reaches **review** without
   submitting. If an employer forces sign-in (spec `accountWall`: SmartProfile login / password field), the run
   stops `blocked: account-required` in both modes and nothing is typed. This driver does **not** create
   SmartRecruiters accounts (out of scope and not needed for guest apply); the mock-ATS "account creation"
   criterion is met by a mock account-wall variant that exercises create-account + code through the mock's
   existing `create-account` flow, with the driver stopping in dry-run and the e2e harness confirming live.
   Follow-up ticket if live SR account creation is ever needed.
8. **Dangerous actions (R15)**: the oneclick "Submit"/"Send application" button (selector + name), import
   buttons (sign-in), "Sign in"/"Create account" (SmartProfile), "Send code"/"Resend". Verification senders
   (R22): `noreply@smartrecruiters.com`, `no-reply@smartrecruiters.com` (seeded as placeholders per scope Q6
   like Greenhouse if unconfirmed).
9. **Metadata (R8)**: `metadata/smartrecruiters.ts` hits the public Posting API
   `https://api.smartrecruiters.com/v1/companies/<Company>/postings/<postingId>` → `open` (active flag / 404 →
   false), no expected questions (the API does not publish screening questions). Same client options as the
   others (public-only, no 429 retry, 5 s timeout, same-origin redirects).
10. **Submit (R17)**: `createSubmitter` on the oneclick submit button, only through the submission gate.

## Files

- `src/drivers/smartrecruiters/{spec.ts,index.ts,form.ts,selectors.ts}` — spec; steps (start → form pages →
  review), shadow-piercing scan, consent handling, import-skip.
- `src/types.ts`, `src/state/schema.ts` — `'smartrecruiters'`.
- `src/detect/markers/{smartrecruiters.ts,index.ts}` — `specMarker(spec)`.
- `src/resolve/ats-url.ts` — `specTarget(smartrecruitersSpec, …)` + subdomain rule.
- `src/metadata/{smartrecruiters.ts,index.ts}`.
- Fixtures `test/fixtures/smartrecruiters/`: `posting.html` (posting page with apply link), `apply.html`
  (oneclick, sanitized from `apply capture` of a real public posting, PII scan green), `multi.html` (multi-step:
  personal info → screening questions → consent → review), `validation.html` (Next shows required-field errors
  until filled), `account-wall.html` (forced sign-in), `shims/` as needed.
- Mock ATS: `MOCK_ATSES` + `'smartrecruiters'`, its submit control (and the account-wall variant's
  create-account control) in `public/mock.js`.
- `README.md` supported list / live QA table row; `.sf/qa/SRI-88.md` live dry-run record (local evidence paths
  only).

## Tests (100% per-file coverage, titles tagged `[R49]`)

- Unit `test/unit/drivers/smartrecruiters.test.ts`: spec valid; URL rules (posting, oneclick, `ni`, careers
  host and subdomain; rejects api/www, bad ids, other hosts, credentials/ports); markers; field map; button
  classes (submit/import/sign-in/send-code are dangerous; Next/Continue advance); consent key per company.
- Unit `test/unit/metadata/smartrecruiters.test.ts`: open/closed/404/garbage payloads, endpoint building.
- Unit resolver/detector tables extended (`resolve`, `detect/url`).
- Integration `test/integration/smartrecruiters.test.ts` (Chromium, fixtures, real engine + guard, dry-run):
  posting → start → form reaches review; multi-page and validation-after-Next reach review; profile import never
  clicked; consent asked once (needs-input), then answered from the saved per-company answer, not for another
  company; account-wall → `blocked:account-required`, nothing typed; submit never clicked (click log + no POST).
- E2E mock ATS: `smartrecruiters` joins `MOCK_ATSES` in `mock-ats.e2e.test.ts` (needs-input → resume →
  review → submit → code → recorded submission); the account-wall variant records `created` via create-account
  + code in live mode with the mock grant.
- `detect.test.ts`/`resolve` suites updated; full suite + `npm run check`.

## Live dry run

Find a current public SmartRecruiters posting on an employer's public careers page, `apply capture` it for the
fixture (sanitize, PII scan), then one headed dry run with the dummy profile; screenshots and `steps.log` stay
under `~/.job-applier/applications/<appId>/`; record outcome + safety grep in `.sf/qa/SRI-88.md`. Per memory,
this can be deferred to final QA if the browser is unavailable in the implement stage; fixtures then fall back
to synthetic ones modelled on the public markup, noted in the PR.

## Risks

- **Shadow DOM**: `apply capture` serializes the light DOM; shadow-root inputs may be lost in fixtures. Mitigate:
  extend capture to inline open shadow roots as declarative shadow DOM (`<template shadowrootmode="open">`) if
  the real page needs it, or build the fixture with equivalent custom elements.
- **SPA markup drift / bot protection** on oneclick-ui (Cloudflare/hCaptcha): the existing challenge detector
  stops the run (`blocked: captcha`) — acceptable outcome for the live record.
- Adding a new `DetectableAts` touches exhaustive maps (markers, metadata providers, mock overlay); typecheck
  finds them.
- Posting-page → oneclick hop crosses to a different path on the same host; the guard/visit host checks must
  allow it (same host, so expected fine).
