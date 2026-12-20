# SRI-85 — iCIMS driver (careers-*.icims.com, iframe portals) [R49]

Builds on merged SRI-80 (driver kit: `drivers/kit/{spec,define,conservative}.ts`, `defineDriver`, `kitSteps`,
account-wall markers, `apply capture --report`, `apply new-driver`), SRI-79 (walker), SRI-56 (Workday account
gate: the "Workday rule"), SRI-63 (mock ATS), SRI-38 (Keychain), SRI-34/R21 (mail codes).

## What iCIMS looks like (to confirm with `apply capture` in implement)

- Posting: `https://careers-<co>.icims.com/jobs/<id>/<slug>/job` (also `/jobs/<id>/job`, `/jobs/<id>/<slug>/login`,
  `/jobs/<id>/<slug>/candidate`, `/jobs/<id>/<slug>/apply`). Prefixes vary (`careers-`, `uscareers-`, `jobs-`,
  `external-`…), always `<prefix>-<co>.icims.com`. Query `in_iframe=1` is the framed variant; `mode=job&iis=…` are tracking.
- Company sites embed `iframe#icims_content_iframe` (src = the icims.com URL with `in_iframe=1`). The icims page
  itself also nests its content in that iframe on the hosted site.
- Flow: login (email → existing account: password; new: create account with name + password, some tenants send
  an email code) → optional resume upload/parse → Profile / contact → Questions → EEO (voluntary) →
  Electronic Signature → Submit.

## Decisions (taken without asking, per the stage rules)

1. **Kit driver.** `src/drivers/icims/{spec.ts,index.ts,account.ts,signature.ts}` via `defineDriver(icimsSpec, hooks)`;
   default conservative walk (`kitSteps`) for profile/questions/EEO pages, with an iCIMS `steps` wrapper that handles
   the login/account page first and the e-signature page last.
2. **Wildcard hosts.** The kit's `urls.hosts` is an exact list; iCIMS tenants are unbounded. Add an optional
   `urls.hostPattern: RegExp` to `AtsSpec` (zod: `hosts` or `hostPattern`, at least one) and teach `specTarget` to
   use it; the matched group is the tenant. Pattern: `^(?:[a-z0-9]+-)?([a-z0-9-]+)\.icims\.com$` excluding
   non-career hosts (`www`, `api`, `cdn`, `login` …). Target: `{ ats:'icims', tenant:<co host label>, jobId:<id>,
   applyUrl: https://<host>/jobs/<id>/<slug|job>/job }` (query dropped; `in_iframe` re-added at navigation only if needed).
   Greenhouse spec unchanged; existing kit-spec tests stay green.
3. **Detection (R7).** `detect/markers/icims.ts` from the spec: app selectors (iCIMS page roots, e.g.
   `.iCIMS_MainWrapper`, `#iCIMS_Header`, `form[action*="icims"]` — finalised from the capture), embed
   `iframe#icims_content_iframe`, `iframe[src*=".icims.com"]`. `DetectableAts` + `state/schema.ts atsName` gain
   `'icims'`; `run.ts namedPosting` recognises an icims.com frame URL so an embed showing another posting is refused.
4. **Resolver (R4).** `resolve/ats-url.ts parseAtsUrl` reads `icimsSpec` (like Greenhouse). Company-site pages with
   an `icims_content_iframe` resolve through the existing embed/public-page path (frame src → `parseAtsUrl`).
5. **Account rule (R20–R22), same as Workday.** iCIMS login page detected by spec `accountWall`-like selectors in an
   `account.ts` step:
   - dry-run: fill the email (and dummy name/password fields if the create form is shown), try Next/Login/Create
     through the guard → `GuardStop` → `blocked: account-required` with fields filled, nothing sent.
   - live: Keychain password for the tenant host → sign in; none → `account.confirmCreate` → generate password,
     store in Keychain before typing, create, read code via `account.verificationEmail` (R21/R40), enter it.
   - Shares Workday's shape; the generic bits (password lifecycle, answer classification) are lifted into
     `src/engine/account-flow.ts` only if the duplication is large; otherwise kept local (scope: no Workday refactor).
6. **E-signature is never auto-signed.** Signature controls (typed full-name signature, "I agree" e-sign checkbox,
   signature date) are never filled. Reaching the signature page ends the walk at `review` with those fields
   listed `skipped: sign it yourself in the browser window` — the candidate signs. The submission gate (R17)
   refuses to submit while a required signature field is empty (iCIMS validation would reject anyway).
7. **Resume parse.** When the "upload resume / autofill" option exists, upload the profile resume (file primitive);
   parsed values are then overwritten from the profile by the conservative fill (idempotent primitives, R23).
   Never pick "use LinkedIn/Indeed profile".
8. **Dangerous actions (R15) / senders (R22).** Submit (`Submit`, `Submit Application`, `#iCIMS_ApplyButton`-type
   final controls from the capture), create-account (`Create Account`, `Register`), sign-in (`Log In`, `Sign In`,
   `Next` on the login form only — scoped by selector), send-verification (`Send code`, `Resend`). Senders:
   synthetic placeholders `no-reply@icims.example` until seeded (scope Q6), as other drivers do. `buttons.final`
   names feed `finalMatchers`.
9. **Live mode.** `submitApplication: createSubmitter(<final submit locator>)`; only the gate's one-time token clicks it.

## Files

- `src/drivers/kit/spec.ts` — `urls.hostPattern` (+ schema, `specTarget`).
- `src/drivers/icims/spec.ts`, `index.ts`, `account.ts`, `signature.ts`, `widgets.ts` (only if the capture shows a
  custom control, e.g. iCIMS's state/country selects with hidden inputs).
- `src/detect/markers/icims.ts`, `markers/index.ts`; `src/types.ts` (`DetectableAts`); `src/state/schema.ts`;
  `src/resolve/ats-url.ts`; `src/engine/run.ts` (`namedPosting`).
- Fixtures `test/fixtures/icims/` (sanitized from `apply capture` of a real public posting, PII scan green):
  `job.html` (posting), `login.html` (email → create-account / sign-in, code step), `apply.html` multi-page
  (profile → questions → EEO → e-signature, hash/step-routed), `apply-validation.html` (required error appears after
  Next), `embed.html` (company page with `icims_content_iframe`), `shims/`.
- Mock ATS: `MOCK_ATSES` + `'icims'`, overlay `mock.js` submit control + create-account/sign-in hooks + code step
  (like Workday), `test/mock-ats/harness.ts` flow for icims.
- `test/fixtures/resolve|detect` additions for URL/marker cases.
- `.sf/qa/SRI-85.md` — the live dry-run record (outcome table + safety grep), evidence kept under
  `~/.job-applier/applications/<appId>/` and not committed.

## Tests (100% per-file coverage, every title tagged `[R49]`)

- Unit `test/unit/drivers/icims.test.ts`: URL rules (each host prefix, `/job`, `/login`, `/candidate`, trailing
  slash, `in_iframe=1`, non-career icims hosts, other domains, bad ids), target shape, marker table, field map,
  button classes (final/advance/dangerous via `classify` + guard matchers), spec validates; kit `hostPattern` cases
  in `kit-spec.test.ts`; signature detection; account step decision table (dry/live × saved/none × confirm yes/no ×
  answers left/error/none/code) with fakes.
- Integration `test/integration/icims.test.ts` (Chromium, fixture server, real engine + guard, dry-run): posting →
  login → `blocked: account-required` with email filled and no POST/click on Create/Log In; apply fixture (signed-in
  variant) walks profile → questions → EEO → signature and ends at `review` with signature fields left for the
  candidate; validation-after-Next variant surfaces the error as needs-input/blocked rather than looping; embed
  fixture detected through the iframe; final button never clicked (click log + no submission).
- Integration `test/integration/mock-ats-icims.test.ts` + `npm run e2e:mock` case: live mode against the mock →
  confirm create → account created with in-memory Keychain → mailed code entered → application walked → candidate
  (test) signs → R17 confirmation → mailed submit code → exactly one recorded submission, no code leak.
- Existing detect/resolve/greenhouse/workday/generic/mock-ats suites unchanged and green; `npm run check`.

## Live dry run

Find a current public iCIMS posting on an employer's own careers page (`careers-*.icims.com`), run
`apply capture` (for fixtures) and one `apply <url>` dry run with the dummy profile, headed, once. Expected:
`blocked: account-required` at the login step with the email filled. Record outcome + local screenshot paths +
the safety grep (no submit / create-account / sign-in / code actions in `steps.log`) in `.sf/qa/SRI-85.md`.
If the network or the posting is unavailable, record that and keep the fixture-based evidence (no fake success).

## Risks

- Real iCIMS markup differs per tenant and the hosted page nests an iframe in itself → markers and selectors come
  from the capture; keep embed + app selectors broad but only iCIMS-specific.
- Wildcard host rule could claim unrelated `*.icims.com` hosts (admin, API) → explicit deny list + tests.
- Login page may be a captcha or SSO (some tenants use "Login with Indeed/LinkedIn") → never clicked; challenge
  detector stops a captcha.
- Parallel R49 driver tickets edit the same shared lists (`DetectableAts`, `atsName`, `markers/index.ts`,
  `MOCK_ATSES`, `mock.js`, `ats-url.ts`) → keep each edit a one-line addition to ease `sync_main` merges.
- E-signature page detection by text ("Electronic Signature", "e-signature") could miss a tenant's wording →
  also detect by control shape (signature input + agree checkbox) and treat any unknown required field there as a stop.
