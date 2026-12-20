# SRI-82 — Payroll-suite ATS pack: UKG, ADP, Paylocity, Dayforce (R49)

Builds on merged SRI-80 (driver kit: `drivers/kit/{spec,define,conservative}.ts`, `defineDriver`,
`specTarget`, `specMarker`, account-wall stop, `apply capture --report`, `apply new-driver`), SRI-79
(walker, `test/fixtures/multipage/`), SRI-63 (mock ATS `test/mock-ats/{server,harness}.ts`,
`public/mock.js`) and the Workday account step (`drivers/workday/steps/account.ts`, `engine/account.ts`,
R20/R21/R40).

## Decisions (taken without asking, per the stage rules)

1. **Four kit drivers, no custom step code unless a portal needs it.** `src/drivers/{ukg,adp,paylocity,dayforce}/`
   each `spec.ts` + `index.ts` (`defineDriver(spec, hooks)`). `DetectableAts` gains the four names;
   `state/schema.ts` `atsName`, `detect/markers/index.ts` (`specMarker(spec)` per ATS, no duplicated
   selectors), `metadata` exhaustive maps and `MOCK_ATSES` follow. Widgets that the conservative fill cannot
   handle (UKG/Dayforce comboboxes, ADP date pickers) stay blank and are reported unless a fixture shows they
   are required, in which case a `widgets` hook is added for that control only.
2. **URL rules (resolver R4) — the kit learns query parameters.** UKG and ADP name the posting in the query,
   so `AtsSpec.urls` gains optional `query: readonly string[]` (parameter names, each with a shape regex) and
   `target(host, groups, params)`. `specTarget` passes `URLSearchParams`; a missing required parameter → no
   match. `state/schema.ts` `persistedTarget` keeps exactly the spec's declared parameters (validated, and
   the job-id one must equal `target.jobId`), dropping the rest, as it does for `gh_jid`/`p` today.
   `resolve/ats-url.ts` `parseAtsUrl` loops over a `specs` list (Greenhouse + the four) instead of one call.
   - UKG: hosts `recruiting.ultipro.com`, `recruiting2.ultipro.com`; path
     `/<tenant>/JobBoard/<boardGuid>/(OpportunityDetail|OpportunityApply)`, query `opportunityId` (GUID) →
     `{ ats:'ukg', tenant, boardToken: boardGuid, jobId: opportunityId }`.
   - ADP WFN: host `workforcenow.adp.com`; path `/mascsr/default/mdf/recruitment/recruitment.html`; query
     `cid` (GUID, tenant) and `jobId` (digits); `ccId`/`lang` kept if present. A `cid` without `jobId` is the
     board, not a posting → no match (the resolver says unsupported; generic then finds no form).
   - Paylocity: host `recruiting.paylocity.com`; path `/Recruiting/Jobs/(Details|Apply)/<digits>` (case-insensitive)
     → apply URL `/Recruiting/Jobs/Apply/<id>`.
   - Dayforce: host `jobs.dayforcehcm.com`; path `/(<locale>/)?<tenant>/<board>/jobs/<id>(/apply)?`.
   Exact path shapes are confirmed against the live postings found in implement (decision 8) before the
   regexes are frozen; fixtures under `test/fixtures/resolve/` carry each shape plus near-misses.
3. **DOM markers (detector R7).** Each spec's `markers.selectors` uses the portal's own roots/ids seen in the
   capture (stable ids/`data-*`, never generic classes). ADP and Dayforce render client-side: markers are
   checked after load like Workday's. No `embed` rules unless a capture shows the portal iframed on employer sites.
4. **Account rule (R20–R22, R40) as a shared kit step.** New `src/drivers/kit/account.ts`, generalised from
   Workday's account step: `AtsSpec.account?` names the controls (email, password, verifyPassword?, consent?,
   signIn, create, toCreate?, toSignIn?, guest?, code?, verify?, notice?). When the conservative fill meets an
   account wall and the spec has `account`:
   - **guest first**: a "continue as guest / apply without account" control (safe class) is used when present;
   - **dry run**: fill email + dummy password, try Create/Sign In through the guard → `GuardStop` →
     `blocked: account-required` with fields filled; nothing submitted;
   - **live**: saved Keychain password → sign in; none → `ctx.account.confirmCreate` (yes required) → generated
     password saved first (`setPassword`, deleted again if nothing was sent) → Create → code via
     `ctx.account.verificationEmail` (mail provider R21/R40; `ask-candidate` fallback) → Verify → walk continues.
   Specs without `account` keep SRI-80's plain stop. Workday is **not** moved onto it (out of scope; risk).
   Keychain key: `tenantHost` for these portals is `<host>/<tenant>` (UKG tenant, ADP `cid`, Dayforce tenant),
   because one host serves every employer; Paylocity uses the host + company id if it has accounts at all.
5. **Dangerous actions (R15) and senders (R22).** Each spec lists: submit (Submit/Submit Application/Apply +
   the form's submit selector), create-account, sign-in, send-verification (send/resend code), and
   `buttons.final`. E-signature fields and consent/attestation checkboxes are **candidate's call** (R49): new
   optional `AtsSpec.candidateOnly` selectors are never filled and are reported "sign/confirm this yourself";
   a required one stops at review on that page (existing kit behaviour). `verificationSenders` and
   `verificationEmail.codePattern` per ATS: synthetic `.example` placeholders like Greenhouse's (scope Q6),
   real ones only if seen in a public help page.
6. **Fixtures (R30, Q7).** Per ATS under `test/fixtures/<ats>/`: `apply capture` of a current public posting
   (dry-run, values cleared, scripts removed), then hand-sanitised and PII-scanned (`npm run pii-scan` green),
   with small vanilla shims (`shims/<ats>.js`) for: multi-page (`?page=` or hash), **validation-after-Next**
   (`?reject=<page>` shows a field error once), **account wall** (`?step=account`, for the account-based ones),
   and a review page whose final button records a click. If a portal blocks headless capture, the fixture is
   rebuilt from the `capture --report` field/button summary plus the rendered DOM seen in the headed live dry
   run, and the ticket note says so.
7. **Mock ATS (R32).** `MOCK_ATSES` += four; `harness.ts` `flows` entries (account-based ones start at
   `?step=account&verify=1`); `mock.js` `submitControls` per ATS, and its Workday-only account branch becomes
   table-driven (`accountControls[ats]`: create/sign-in/verify selectors and the post-verify redirect) so UKG,
   ADP and Dayforce run real Create Account → mailed code → Verify → application → R17 Submit → code →
   confirmation. `test/e2e/mock-ats.e2e.test.ts` covers all four; the regular integration suite runs one
   account-based flow (Dayforce) end to end for coverage.
8. **Live dry run (no submit, no account, no code).** In implement: for each ATS find a current posting from an
   employer's own public careers page, run `apply <url>` in dry-run with the dummy profile. Screenshots and the
   run log stay under `~/.job-applier/` (never committed); `.sf/qa/SRI-82.md` records URL host, outcome
   (`review` / `blocked:account-required`), page count, and a grep of the dry-run log/audit showing **zero**
   submit/create-account/sign-in/send-code clicks. Selector or URL drift found here is fixed in the specs.

## Files

- `src/types.ts` (`DetectableAts`), `src/state/schema.ts` (`atsName`, spec query params in `persistedTarget`),
  `src/detect/markers/{index,ukg,adp,paylocity,dayforce}.ts`, `src/resolve/ats-url.ts` (spec list),
  `src/metadata/index.ts` (no API: `undefined` hints), `src/engine/run.ts` only if account services must be
  passed for kit drivers (they already get `ctx.account`).
- `src/drivers/kit/spec.ts` (`urls.query`, `account`, `candidateOnly`, zod), `kit/define.ts` (account hook in
  `kitSteps`), `kit/conservative.ts` (`candidateOnly` skip), new `kit/account.ts`.
- `src/drivers/{ukg,adp,paylocity,dayforce}/{spec,index}.ts`.
- `test/fixtures/{ukg,adp,paylocity,dayforce}/` (+ `shims/`), `test/fixtures/detect/<ats>.html`,
  `test/fixtures/multipage/README.md` rows; `.pii-allowlist` only for dummy data.
- `test/mock-ats/{server.ts,harness.ts,public/mock.js}`, `test/e2e/mock-ats.e2e.test.ts`.
- `README.md` supported-ATS list; `.sf/qa/SRI-82.md` (live dry-run outcome, no screenshots).

## Tests (100% per-file coverage, every title tagged `[R49]`)

- Unit `test/unit/drivers/<ats>.test.ts` ×4: spec validates; URL rules (each real shape, locale/apply variants,
  near-misses, wrong host, missing query params); target + persisted query round trip; field map lookups;
  button classes (advance/final/dangerous via the guard's classifier); senders + code regex on a sample mail.
- Unit `test/unit/drivers/kit-account.test.ts`: dry run → blocked with dummy fill and a guard refusal; live
  sign-in ok/err/no-answer; create declined/accepted; password saved-then-deleted on failure; code ok/wrong/
  ask-candidate; guest preferred. `kit-spec.test.ts` additions for `query`, `account`, `candidateOnly`.
- Unit resolve/detect/state additions for the four ATSes (no regressions in Greenhouse/Workday cases).
- Integration (Chromium, fixture server, real engine + guard, dry-run) `test/integration/<ats>.test.ts` ×4:
  single and multi-page fixtures reach `review`; validation-after-Next is fixed and still reaches review;
  account-based fixtures stop at `blocked:account-required` with email filled and no create/sign-in POST;
  final button never clicked (shim click log); candidate-only fields untouched; detect + resolve on fixtures.
- Integration `mock-ats-flow.test.ts`: Dayforce live mock flow (create account → code → submit → code →
  one submission, one account, no leaks). E2E: all four.
- `npm run check` (typecheck, lint, coverage) and `npm run pii-scan`.

## Risks

- **Real DOM unknown until capture**; ADP/Dayforce are SPAs with generated classes, and some portals may
  bot-wall headless Chromium. Mitigation: markers from stable ids only, fallback fixture path (decision 6),
  live dry run headed if needed; anything unverifiable is noted for SRI-91.
- **Query-carrying postings** touch `persistedTarget` and the resolver's tracking-param stripping
  (`resolve/tracking.ts`): ensure `opportunityId`/`cid`/`jobId` survive and other ATSes' behaviour is unchanged.
- **Shared hosts** make a per-host Keychain entry wrong; the `<host>/<tenant>` key must be used consistently
  by sign-in, create and cleanup, and the mock's memory keychain.
- Generalising `mock.js`'s account branch must keep the Workday flow byte-for-byte equivalent (its e2e and
  `mock-ats-flow` tests run unchanged).
- Adding four names to `DetectableAts` ripples through exhaustive records; typecheck finds them.
- Size: four drivers + shared account step + fixtures in one ticket. If the live captures force custom step code
  for a portal beyond small widget hooks, that portal's extra widgets go to a follow-up ticket rather than
  stretching this one, keeping the account rule and stop-at-review behaviour intact.

## Implementation notes

- Live captures (December 2026) changed the plan in places: UKG's OpportunityApply goes straight to UKG's Auth0 sign-in host
  (`signin-us.ultipro.com`), so the engine hands a page that is the target driver's own account wall to the driver instead of
  its login check (the driver is loaded only when the page reads as a login wall or detection finds no known ATS). ADP opens
  the application from the job description's Apply (`spec.start`) and its name-and-email step mails a code (code-only
  account). Dayforce offers "Apply without an Account" (guest, taken first). Paylocity has no account and ties no labels to
  its inputs (field map by automation id and selector).
- Kit additions: `urls.query` (query-named postings, kept on the stored target), `account` (`kit/account.ts`), `start`,
  `dismiss` (banners refused or closed, also after each page), `candidateOnly` (signatures and consents always stop the
  walk for the candidate), `fields.selectors`, and a typeahead select helper (`kit/typeahead.ts`) behind Paylocity's and
  Dayforce's widget hooks. Every kit driver gets a `submitApplication` for the R17 gate.
- Keychain key for shared hosts: `<host>/<tenant>`.
- Fixes found by the live runs, each with a test: see `.sf/qa/SRI-82.md`.
- Not done here (follow-ups): live sign-in through native-posting forms (UKG, Dayforce: the guard refuses native submits),
  Dayforce's masked phone read-back and section-scoped duplicate labels, Paylocity's footnote-style field errors.
