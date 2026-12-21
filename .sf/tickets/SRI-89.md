# SRI-89 — SAP SuccessFactors driver (career*.successfactors.com/.eu, custom domains) [R49]

Builds on merged SRI-80 (driver kit: `drivers/kit/{spec,define,conservative}.ts`, `defineDriver`, `specTarget`,
`specMarker`, `apply capture --report`), SRI-82 (kit `account` step `kit/account.ts`, `urls.query`,
`candidateOnly`, `start`, `dismiss`, typeahead helper, `<host>/<tenant>` Keychain key), SRI-85 (`urls.hostPattern`,
embed markers, guard allowance for page-step buttons), SRI-79 (walker), SRI-63 (mock ATS), SRI-38 (Keychain),
SRI-34/R21/R40 (mail codes). `resolve/destination-ats.ts` already names `successfactors` (board resolution only).

## What SuccessFactors looks like (to confirm with `apply capture` in implement)

- Hosted career site: `https://career<N>.successfactors.com/career?company=<companyId>&career_job_req_id=<id>`
  (also `.../sfcareer/jobreqcareer?jobId=<id>&company=<companyId>`, `career_ns=job_listing`, `navBarLevel=JOB_SEARCH`,
  `.eu` hosts `career<N>.successfactors.eu`, `careerNN.sapsf.com/.eu`). Posting named by query: `company` + job id.
- Recruiting Marketing (RMK) custom domains: `jobs.<co>.com/job/<city>-<slug>/<digits>/` — a SuccessFactors-powered
  site on the employer's domain; Apply links go to `career<N>.successfactors.*/career?...&career_job_req_id=`.
- Flow: Apply → sign in / create account (email, password, confirm, privacy-statement accept on create; some tenants
  mail a code) → long single application page split into sections (resume upload + "parse", profile, work/education,
  questionnaire, EEO) or a multi-page wizard on newer tenants → data-privacy consent dialog/statement → Submit.

## Decisions (taken without asking, per the stage rules)

1. **Kit driver.** `src/drivers/successfactors/{spec.ts,index.ts}` via `defineDriver(spec, hooks)`, plus
   `consent.ts` (decision 6) and `widgets.ts` only if the capture shows a control the conservative fill cannot set.
   `DetectableAts`, `state/schema.ts atsName`, `metadata` exhaustive maps, `markers/index.ts`, `MOCK_ATSES` += `'successfactors'`.
2. **URL rules (R4).** `urls.hostPattern` `^(?:career\d*|performancemanager\d*)\.(?:successfactors|sapsf)\.(?:com|eu)$`,
   path `^/(?:career|sfcareer/jobreqcareer)$`, `urls.query` `company` (`[A-Za-z0-9_-]{1,40}`) + job id. The kit's
   `query` needs every key present; SF names the id `career_job_req_id` or `jobId`, so add an optional
   alternative-key form only if a one-line kit change does it cleanly (else two path rules/specs are not possible —
   fall back to a small `target` that reads either key and `query: { company }`). Target
   `{ ats:'successfactors', tenant: company, jobId, applyUrl: https://<host>/career?company=<c>&career_job_req_id=<id>&career_ns=job_application }`.
   Persisted target keeps only `company` and the job id.
3. **Custom domains.** Not resolvable by URL (any `jobs.<co>.com`). Detection by DOM (decision 4); the resolver's
   public-page path follows the page's Apply link (href to a successfactors host) → `parseAtsUrl`. No guessing of
   custom hosts in URL rules.
4. **Markers (R7).** Stable ids/attributes from the capture only: SF career-site roots (e.g. `#career_job_req`,
   `form[name="careerJobReqForm"]`, `[id^="sfcareer"]`) and RMK roots (`meta[name="keywords"]`-free; e.g.
   `a[href*=".successfactors."][href*="career_job_req_id"]`, `.jobDisplayShell`, `#content .jobdescription` +
   `data-careersite-propertyid`) — finalised from captures; embed `iframe[src*=".successfactors."]`.
5. **Account rule (R20–R22, R40) via the kit's `account` step**, same as UKG/Dayforce: `account.markers` (SF login
   form), `email`, `password`, `verifyPassword`, `fields` (first/last name, country), `consent` (account privacy
   statement — ticked only after the candidate's yes, as the kit already does), `signIn`, `toCreate`, `create`,
   `code`/`verify` if a tenant mails one. Dry run: fields filled, Create/Sign In refused by the guard →
   `blocked: account-required`, nothing sent. Live: Keychain password for `<host>/<company>` (`accountKey`) → sign
   in; none → `confirmCreate` → generated password saved first → create → mailed code → walk continues.
6. **Data-privacy consent: ask once, remember per company.** The application's data-privacy statement acceptance
   is the candidate's call (scope R49) but must not stop every SF application at the same company. A driver
   `override` plan (sync; the saved answer is read before the page fill in a `steps` wrapper) for fields matching
   the spec's `consent` selectors/labels:
   - saved answer `yes` for this company → `fill true`; saved `no` → `stop` ("you declined <company>'s privacy
     statement");
   - none → `ask` a `PendingQuestion` (type `radio`, options Yes/No, required, label naming the company and the
     statement) whose key is `data privacy consent <normalized company>` — `apply resume` saves it with
     `saveAnswer`, so the next run at the same company fills it and another company asks again.
   - Marked never-draft (AI live/draft answering never answers it): add the key prefix to the never-draft list.
   E-signatures stay `candidateOnly` (stop at review). Company = `target.tenant` (SF `company` id) so custom-domain
   and hosted postings of one employer share it.
7. **Resume parse.** When "Upload resume / parse" is offered, upload the profile resume via `fields.selectors`
   (`resume`); parsed values are overwritten from the profile (idempotent primitives, R23). Never pick
   "apply with LinkedIn/Indeed/SEEK".
8. **Dangerous actions (R15) / senders (R22).** Submit (`Apply`, `Submit`, `Submit Application`, the form's final
   submit id), create-account (`Create Account`, `Register`), sign-in (`Sign In`, `Log in`), send-verification
   (`Send code`, `Resend`), `buttons.final` → finalMatchers. Senders: synthetic `no-reply@successfactors.example`
   placeholders (scope Q6), real ones only if seen on a public SAP help page. `submitApplication:
   createSubmitter(submitButton)`.
9. **Long form.** Single page with many sections = one walker page; collapsed sections ("Add" rows for work
   history) are left blank if optional, and `stop` at review if required and not fillable (reported).

## Files

- `src/drivers/successfactors/{spec,index,consent}.ts` (+ `widgets.ts` if needed).
- `src/detect/markers/{successfactors,index}.ts`; `src/types.ts`; `src/state/schema.ts`; `src/metadata/index.ts`;
  `src/resolve/ats-url.ts` (`urlSpecs` += spec); `src/drivers/kit/spec.ts` only if the job-id alternative key is needed;
  never-draft list (`src/draft/` / `src/ai/` category table) += consent key.
- Fixtures `test/fixtures/successfactors/` (sanitized `apply capture` of a real public posting, PII scan green):
  `job.html` (hosted posting), `rmk.html` (custom-domain posting with Apply link), `login.html` (sign-in / create
  account with privacy checkbox), `apply.html` multi-section + multi-page variant (`?page=`), validation-after-Next
  (`?reject=<page>`), consent dialog, review/final with click log; `shims/successfactors.js`; `test/fixtures/detect/successfactors.html`.
- Mock ATS: `MOCK_ATSES`, `harness.ts` flow (`?step=account&verify=1`), `public/mock.js` `submitControls` +
  `accountControls.successfactors`; `test/e2e/mock-ats.e2e.test.ts` case.
- `README.md` supported list; `.sf/qa/SRI-89.md` live dry-run record (no screenshots committed).

## Tests (100% per-file coverage, every title tagged `[R49]`)

- Unit `test/unit/drivers/successfactors.test.ts`: spec validates; URL rules (career/career8/career2.successfactors.eu,
  sapsf hosts, both id keys, `sfcareer/jobreqcareer`, missing company/id, non-career SF hosts like `api*`, other
  domains); target + persisted query round trip; marker table; field map; button classes via guard classifier;
  sender + code regex; consent plan table (saved yes / saved no / none → ask, key per company, never-draft).
- Unit resolve/detect/state/store additions; kit-spec addition if the kit changes.
- Integration `test/integration/successfactors.test.ts` (Chromium, fixture server, real engine + guard, dry run):
  hosted posting → login → `blocked: account-required` with email/name filled, no create/sign-in click/POST;
  signed-in apply (single long page and multi-page) → `needs-input` for privacy consent, then with the answer saved
  → `review`; validation-after-Next fixed and still reaches review; RMK page detected and resolved via Apply link;
  final button never clicked (click log); e-signature untouched; second company asks again.
- Integration `test/integration/mock-ats-successfactors.test.ts`: live mock → confirm create → in-memory Keychain →
  mailed code → consent answered → R17 confirm → exactly one submission, one account, no code leak.
- `npm run check` (typecheck, lint, coverage) and `npm run pii-scan`; all existing driver suites green.

## Live dry run

Find a current public SuccessFactors posting from an employer's own careers page (hosted `career*.successfactors.*`
and, if possible, one RMK custom domain), `apply capture` for fixtures, then one headed `apply <url>` dry run with
the dummy profile. Expected `blocked: account-required` with fields filled. Record host, outcome, local screenshot
paths and a safety grep of `steps.log` (zero submit/create-account/sign-in/send-code actions) in `.sf/qa/SRI-89.md`.
If unavailable or bot-walled, record that honestly and keep fixture evidence.

## Risks

- SF markup is old (JSF/UI5, generated ids like `__input12`) → markers/selectors from stable names/attributes only;
  UI5 comboboxes may need the kit typeahead helper.
- Two job-id query keys vs the kit's all-required `query` → small kit extension or a `target` that reads both; tests
  keep other specs' behaviour unchanged.
- Custom domains cannot be matched by URL; mis-detection risk on RMK markers that other sites share → require an
  SF-specific Apply href plus an RMK root.
- Consent memory changes a "candidate's call" rule: only an explicit candidate answer fills it, never AI, keyed per
  company; a "no" never ticks.
- Parallel R49 tickets edit the same shared lists → keep each edit a one-line addition for `sync_main`.
- Captcha on SF login in some tenants → challenge detector stops; never solved.

## Implementation notes

Live captures (December 2026) changed the plan in places; details and evidence are in `.sf/qa/SRI-89.md`.

- **URL rule.** The rule is a host pattern (`career<N>.successfactors|sapsf.com|eu`) plus a `company` query value. The
  requisition comes from `career_job_req_id` or `jobId`. Rather than extending the kit's `query` with alternatives, a
  spec's `target` may now return undefined.
- **RMK (custom domains).** Found by their page (`.jobDisplayShell` and the `/talentcommunity/apply/` link).
  - Apply Now runs page script: it posts the job, then a form, to the hosted sign-in, and loading the href alone lands
    on the job search (seen live).
  - "Apply Now" reads as sending to the guard, so the run stops at `account-required` there for the candidate. It never
    presses or loads it.
  - Planned decision 3 (following the Apply link) is replaced by this stop. A scoped guard allowance is a follow-up.
- **Native-post page steps.** The posting's Apply, Sign In and Create Account post `#careerform` natively. They are the
  driver's `formNavigation` page steps, as in iCIMS. Sign In and Create Account stay account actions for the guard.
- **Kit additions.**
  - `beforeFill`: a per-page hook, used for the application's statement dialog.
  - `account.consentAccept`: terms that open in a dialog.
  - `account.passwordLength`: SuccessFactors caps passwords at 18. `generateTenantPassword(length)` honours it, and the
    dry-run placeholder is cut to it.
  - Select fields in the account form.
  - A live account step stops when the form shows a reCAPTCHA.
- **Engine.** A captcha on the driver's own account form is that step's, as a login wall already was. A dry run stops at
  `account-required`.
- **Consent memory.** The answer key is `data privacy consent <company id>`, saved like any answer. The company id comes
  from the page's own `#career_company` field, so hosted links and later pages agree. The question is never drafted by
  the model (attestation category).
- **Not separate fixtures.**
  - A long single-page form is one walker page, and the multi-page fixture's first step stands for it.
  - The application page behind the sign-in is synthetic, because it was not seen live.
