# SRI-99 — SMB and staffing ATS pack C (R54)

Zoho Recruit, Manatal, Comeet, Freshteam, Paycom, Paycor, ClearCompany, ApplicantPro, Bullhorn, Ceipal.

Builds on merged SRI-80 (driver kit `src/drivers/kit/{spec,define,conservative}.ts`, `defineSpec`/`defineDriver`,
`specTarget`, `specMarker`, `apply capture --report`, `apply new-driver`), SRI-79 (walker), SRI-63 (mock ATS) and
SRI-82, the template for this ticket: `kit/account.ts` (Workday account rule as data), `urls.query`, `hostPattern`,
`start`, `dismiss`, `candidateOnly`, `fields.selectors`, `kit/typeahead.ts`, `test/support/pack.ts`,
`test/fixtures/generic/shims/pack.js`, per-ATS `accountControls` in `mock.js`.

## Decisions (taken without asking, per the stage rules)

1. **Ten kit drivers, data first.** `src/drivers/<ats>/{spec,index}.ts` for `zoho`, `manatal`, `comeet`,
   `freshteam`, `paycom`, `paycor`, `clearcompany`, `applicantpro`, `bullhorn`, `ceipal`; `widgets.ts` only when a
   capture shows a required control the conservative fill cannot set. `DetectableAts` (src/types.ts), `state/schema.ts`
   `atsName`, `detect/markers/<ats>.ts` + `index.ts` (`specMarker(spec)`), `metadata` exhaustive maps (no API:
   `undefined` hints), `drivers/registry.ts` and `resolve/ats-url.ts` `urlSpecs` gain all ten.
2. **URL rules (R4)** — draft shapes, frozen only after checking live postings in implement:
   - Zoho Recruit: `hostPattern ^([a-z0-9-]+)\.zohorecruit\.(com|eu|in|com\.au)$`, path `/jobs/<Board>/<digits>/<slug>?(/apply)?`.
   - Manatal: `careers-page.com` (+`www.`), path `/<company>/job/<id>(/apply)?`.
   - Comeet: `www.comeet.com`, path `/jobs/<company>/<companyUid>/<slug>/<positionUid>`; `markers.embed` for its
     widget on employer sites (`comeet.co/careers-api` iframe/script) if a capture shows one.
   - Freshteam: `hostPattern <co>.freshteam.com`, path `/jobs/<id>/<slug>?(/applications/new)?`.
   - Paycom: `www.paycomonline.net`, path `/v4/ats/web.php/jobs/ViewJobDetails`, query `job` (digits) + `clientkey`
     (tenant) — uses `urls.query`; a board URL without `job` → no match.
   - Paycor: `recruitingbypaycor.com`, path `/career/(JobIntroduction|CandidateEntry).action`, query `clientId` + `id`.
   - ClearCompany: `hostPattern <co>.hrmdirect.com`, path `/employment/job-opening.php`, query `req`; plus
     `<co>.clearcompany.com/careers/jobs/<uuid>` if live postings use it.
   - ApplicantPro: `hostPattern <co>.applicantpro.com`, path `/jobs/<digits>(.html)?` (and `/apply`).
   - Bullhorn: hosted OSCP boards (`*.bullhornstaffing.com`, `jobs.bullhornstaffing.com/<co>`) with hash routes
     `#/jobs/<id>`: the kit `specTarget` reads the fragment only if needed — prefer markers-only detection (OSCP
     `<app-root>`/`novo-*` markers) when the board lives on the agency's own domain.
   - Ceipal: `hostPattern <co>.ceipal.com` / `jobsapi.ceipal.com` career portal, path `/.../job-details/<id>`; markers
     for the embedded `ceipal` careers widget.
   Tenant goes in `tenant`; Keychain key is `<host>/<tenant>` on shared hosts (Paycom, Paycor, Manatal, Comeet).
   Fixtures under `test/fixtures/resolve/` carry every shape plus near-misses (wrong host, board-only, missing query).
3. **Markers (R7).** Stable ids / `data-*` / app roots only, from captures; SPA portals (Manatal, Freshteam, Bullhorn
   OSCP, Ceipal) checked after load like Workday.
4. **Accounts (R20–R22, R40).** Use the shared `kit/account.ts`; a spec declares `account` only where the live portal
   asks for one (expected: Zoho Recruit candidate portal and Paycor sign-in on some tenants; Bullhorn/Ceipal guest
   apply with resume first via `account.guest`). Dry run → `blocked:account-required` with fields filled; live →
   Keychain password or confirmed create, code via mail provider. Others: no `account`, plain kit wall stop.
5. **Guard (R15) and senders (R22).** Each spec lists submit, create-account, sign-in and send-code matchers,
   `buttons.advance/final`; e-signatures, attestations and SMS/marketing consents are `candidateOnly` (always).
   `verificationSenders` and anchored `codePattern`s use synthetic placeholders unless a public help page shows real ones.
6. **Fixtures (R30).** `test/fixtures/<ats>/apply.html` from `apply capture` of a live public posting, sanitised,
   scripts removed, driven by the shared `pack.js` shim (`?screen=`, `?reject=<n>` validation-after-Next,
   `?guest=0` account wall); multi-page variant per ATS; `npm run pii-scan` green. If a portal blocks headless capture,
   rebuild from `capture --report` + the headed live DOM and note it. `test/fixtures/detect/<ats>.html` +
   `multipage/README.md` rows.
7. **Mock ATS (R32).** `MOCK_ATSES` += ten; `harness.ts` flows and `mock.js` `submitControls`/`accountControls` so
   real submit (R17 gate), account creation and code entry run locally; e2e covers all ten, integration runs one
   account-based flow (Zoho) end to end.
8. **Live dry run.** Per portal, a current posting found on an employer's/agency's public careers page, `apply <url>`
   in dry-run with the synthetic dummy profile; screenshots and logs under `~/.job-applier-live/sri-99/` (never
   committed); `.sf/qa/SRI-99.md` records host, outcome, pages, and the log grep showing zero submit/create/sign-in/
   send-code clicks. Drift found live is fixed in the specs with a regression test.

## Files

- `src/types.ts`, `src/state/schema.ts`, `src/detect/markers/{index,<ats>}.ts`, `src/resolve/ats-url.ts`,
  `src/resolve/tracking.ts` (keep `job`/`clientkey`/`clientId`/`id`/`req` for those hosts), `src/metadata/index.ts`,
  `src/drivers/registry.ts`, `src/drivers/<ats>/{spec,index,widgets?}.ts` ×10.
- Kit changes only if needed (e.g. hash-route targets for Bullhorn); kept generic and tested in `kit-spec.test.ts`.
- `test/fixtures/<ats>/`, `test/fixtures/{detect,resolve,multipage}/`, `test/mock-ats/{server,harness}.ts`,
  `test/mock-ats/public/mock.js`, `.pii-allowlist` (dummy data only), `README.md` supported list, `.sf/qa/SRI-99.md`.

## Tests (100% per-file coverage, titles tagged `[R54]`)

- Unit `test/unit/drivers/smb-pack.test.ts`: each spec validates; URL rules (real shapes, variants, near-misses,
  missing query); target/persisted-target round trip; field-map lookups; button classes via the guard classifier;
  senders and code regex on a sample mail. Resolve/detect/state/tracking additions with no regressions.
- Integration (Chromium, fixture server, real engine + guard, dry-run) `test/integration/<ats>.test.ts` ×10:
  single and multi-page reach `review`; validation-after-Next recovers; account-based fixtures stop at
  `blocked:account-required` with email filled and no create/sign-in click (shim click log); final never clicked;
  candidate-only fields untouched; detect + resolve on fixtures.
- `mock-ats-flow.test.ts` (Zoho live mock: create → code → submit → one submission), e2e for all ten.
- `npm run check` (typecheck, lint, coverage) and `npm run pii-scan`.

## Risks

- Ten portals in one ticket: largest risk is size. Keep each driver pure data; any portal needing custom step code
  beyond a small widget hook gets a follow-up ticket instead of stretching this one.
- Real DOM and URL shapes unknown until capture; several are SPAs (Bullhorn OSCP, Ceipal, Manatal) or embedded on
  agency domains — markers-only detection, no guessed generic classes.
- Bot walls / captchas on headless capture (Paycom, Paycor): fall back per decision 6; challenge stops are fine.
- Query-named postings must survive `tracking.ts` stripping without changing other ATSes.
- Exhaustive `DetectableAts` records ripple; typecheck catches them. Parallel pack tickets (A/B) touch the same
  lists → merge conflicts handled in sync_main by keeping both sides.
- Live runs must never submit, create accounts or request codes; verified by log grep in `.sf/qa/SRI-99.md`.

## Implementation notes

- Live postings (December 2026) changed the draft URL rules: Paycom names its posting in the path
  (`/v4/ats/web.php/portal/<client key>/jobs/<id>`), ClearCompany's postings live at
  `<company>.clearcompany.com/careers/jobs/<uuid>/apply` (hrmdirect.com now redirects to the `apply.clearcompany.com`
  board, whose `?jobId=` links resolve to it), Paycor's application is `SubmitResume.action?clientId=&id=`. Bullhorn's
  OSCP and CEIPAL's portals live on agencies' domains: no URL rule, recognised by their pages. A URL rule's `target`
  may now decline (board links without a job).
- Account-based: Paycom (Apply → "Save your application" → Continue creates the account) and ApplicantPro ("Continue
  with email", a one-time code), on the shared kit account step; dry runs stop at `blocked: account-required`.
- Kit additions: `ready` (wait for a late-rendering application before and after opening it: Zoho Recruit's skeleton,
  Paycom's slow posting) and `kit/gated.ts` (Freshteam, CEIPAL and Bullhorn open their forms only from "Apply Now",
  which the guard refuses by name in every mode: the run stops and says why). Comeet's hook follows its application
  into Comeet's frame and records the frame on the run, so review and R17's submitter look there.
- Detection now checks every ATS's markers in one round trip per frame (`detect/page-scripts/markers.ts`): with twenty
  ATSes the per-ATS queries missed short deadlines on a loaded machine. Embed slots seen on a URL are remembered.
  Greenhouse's legacy `form#application_form` marker excludes CEIPAL's guest modal.
- Fixtures share `generic/shims/pack.js` (new: `one=1` one-page variant, `data-reveal`, input-submit footers). Tests:
  `test/unit/drivers/smb-pack.test.ts`, `test/integration/smb-pack.test.ts`, detect fixtures, one integration mock flow
  (ApplicantPro: account + code + submit) and all ten in `npm run e2e:mock`.
- Not done here (follow-ups SRI-209, SRI-210): a narrow driver-declared guard exception for in-page "Apply Now" openers; phone widgets
  with country pickers/masks reading back reformatted; Zoho's salutation picker and repeated address labels.
- Test evidence (December 20, 2026, machine shared with other workspaces' suites): the last full coverage run had 4546
  passed and 10 failed, with one more file failing at startup; every one of those tests has since passed on this branch.
  No single full run was green. Two tests (`email/reader`, `workday-experience`) stay flaky under load, failing 3 of 4
  runs on both unchanged main and this branch. Per-file coverage is 100% across the full run and the targeted rerun
  taken together. All ten `e2e:mock` flows pass.
