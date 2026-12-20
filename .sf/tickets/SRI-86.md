# SRI-86 — Lever driver (jobs.lever.co, embedded Lever) (R49)

Builds on SRI-80's driver kit (`src/drivers/kit/`: `defineSpec`, `defineDriver`, `specMarker`, `specTarget`,
conservative fill + shared walker), the Greenhouse spec as the model, the mock ATS (SRI-63) and the
resolver/detector. Lever is the first R49 driver, so it also adds the small, reusable plumbing an R49 driver
needs (a fifth `DetectableAts`, a fifth mock flow, hCaptcha in the challenge detector).

## Decisions (taken without asking, per the stage rules)

1. **Spec-first, kit fill.** `src/drivers/lever/spec.ts` holds every Lever fact: hosts `jobs.lever.co` and
   `jobs.eu.lever.co`, path `^/([\w.-]+)/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:/apply)?$` →
   `{ ats: 'lever', boardToken: <company>, jobId: <postingId>, applyUrl: https://<host>/<company>/<id>/apply }`
   (the posting page and `/apply` resolve to the same target; we always open `/apply`). Markers: the apply
   form (`form#application-form` inside `.application-page`/`[data-qa="application-form"]`-style hooks,
   exact selectors confirmed from the live capture; must not collide with Greenhouse's
   `form#application-form.application--form`), embed: `iframe[src*="jobs.lever.co"]`. Field map by
   Lever's stable `name` attributes and labels: `name`→`contact.fullName`(or first+last per profile schema),
   `email`, `phone`, `org`→current company, `location`, `urls[LinkedIn]`, `urls[GitHub]`,
   `urls[Portfolio]`/`urls[Other]`, resume file `input[name=resume]`. Custom questions
   (`cards[<uuid>][fieldN]`) go through the kit's normal label matching; unknown required ones →
   `needs-input`. EEO (`eeo[gender|race|veteran|disability]`) via label matching to the profile's EEO answers;
   consent checkboxes are never ticked by us (R49: candidate's call) — left blank and listed.
2. **Thin hooks only where the kit lacks a widget.** `src/drivers/lever/index.ts` = `defineDriver(leverSpec,
   { widgets, submitApplication })`. Widgets: Lever's resume upload (hidden file input behind a button; the
   kit's resume upload if it already handles it, else a widget hook) and the location autocomplete (type, pick
   the exact suggestion, else leave blank + report). `submitApplication` via `createSubmitter` on the submit
   button (`#btn-submit` / "Submit application"), only reachable through the R17 submission gate.
3. **Dangerous actions (R15).** `submit`: the form's submit button by selector and role/name
   `/submit application/i`. No create-account/sign-in (Lever has no candidate accounts). Verification senders
   (R22): synthetic placeholders like Greenhouse (`no-reply@lever.example`, `no-reply@hire.lever.example`),
   real ones seeded per scope Q6.
4. **Account rule.** Lever is not account-based, so the "stop at `blocked:account-required`" criterion applies
   only defensively: the spec's `accountWall` (password field / "sign in" form inside the page) makes the kit
   stop with `account-required`; one fixture variant (`wall.html`) proves it. Noted in the PR.
5. **Types/registry.** `DetectableAts` gains `'lever'`; `state/schema.ts` `atsName` enum too;
   `detect/markers/lever.ts` = `specMarker(leverSpec)` and added to `markers`; `resolve/ats-url.ts`
   `parseAtsUrl` tries `specTarget(leverSpec, …)`; `destination-ats.ts` drops `lever` (now a real driver, so
   board resolvers that pointed at "lever (no driver)" now yield a target — check SRI-81/100 tests that assert
   on it and update them to the new, better outcome). Embedded Lever on a company site: the resolver follows a
   company page's `a[href*="jobs.lever.co/…"]`/iframe only when it is the one apply link (reuse the existing
   apply-link path; no guessing between several postings → `unsupported` as today).
6. **Metadata (R8).** `src/metadata/lever.ts`: `GET https://api.lever.co/v0/postings/<company>/<id>`
   (`api.eu.lever.co` for the EU host). 200 with a posting → `open: true`; 404 → `open: false`; anything else →
   unknown. Lever's public API exposes no application questions, so `expectedQuestions: []`. Optional and
   non-blocking, as the others.
7. **hCaptcha (R18).** `browser/page-scripts/recaptcha.ts` → generalised `hasVisibleCaptcha`: also
   `iframe[src*="hcaptcha.com"]`, `.h-captcha`, with the same "invisible / off-screen / hidden is not a
   challenge" rules (`data-size="invisible"`, `size=invisible` in src). A visible hCaptcha → `blocked:captcha`,
   exit 20. Regression tests for both visible and invisible hCaptcha.
8. **Fixtures (R30).** `test/fixtures/lever/`: `apply.html` (posting header + single-page form: resume, name,
   email, phone, org, location, urls, two custom question cards incl. a required one, EEO survey, consent
   checkbox, invisible hCaptcha placeholder), `multi.html` (same form split across hash-routed pages with a
   Next button — the "multi-page" variant the ticket asks for; Lever itself is single-page),
   `validation.html` (Next shows an inline required error the first time), `embed.html` (company page with a
   Lever iframe), `wall.html`, `captcha.html` (visible hCaptcha), `shims/lever.js` (vanilla JS for upload
   button, location suggestions, page switching). Built from an `apply capture` of a real public posting found
   on an employer's careers page, values cleared, scripts removed, then the PII scan (`npm` pre-commit /
   `scanText`) must be green. No vendor JS.
9. **Mock ATS (R32).** `MOCK_ATSES` += `'lever'`; `mock.js` `submitControls.lever`; `harness.ts`
   `flows.lever` (`/job/<uuid>/lever/apply.html`, a profile override that leaves the required custom question
   unanswered so the flow exercises needs-input → resume). Flow: needs-input → review → R17 submit → mailed
   code → confirmation, one recorded submission. Account creation is not part of Lever's real flow; the
   Workday mock flow continues to cover it (noted in the PR rather than inventing a fake Lever account).
10. **Live dry run.** In this ticket's qa stage: find a current public Lever posting on an employer's own
    careers page, run `apply <url>` with the dummy profile in dry-run, keep screenshots/logs under
    `~/.job-applier/applications/<appId>/`, record outcome in `.sf/qa/SRI-86.md` (paths only) with the same
    "no submit/account/code lines in steps.log" evidence as SRI-57. A captcha stop is recorded, never bypassed.

## Files

- New: `src/drivers/lever/{spec.ts,index.ts}` (+ `widgets.ts` if hooks are needed), `src/detect/markers/lever.ts`,
  `src/metadata/lever.ts`, `test/fixtures/lever/*`.
- Changed: `src/types.ts`, `src/state/schema.ts` (+ any lever jobId rule), `src/detect/markers/index.ts`,
  `src/resolve/ats-url.ts`, `src/resolve/destination-ats.ts`, `src/metadata/index.ts`,
  `src/browser/page-scripts/recaptcha.ts`, `src/browser/challenge.ts`, `src/scaffold/new-driver.ts` (if it
  enumerates mock ATSes), `test/mock-ats/{server.ts,harness.ts,public/mock.js}`, exhaustive maps the
  typechecker flags.

## Tests (100% per-file coverage; every new title tagged `[R49]`)

- Unit `test/unit/drivers/lever.test.ts`: spec validates; URL rules (posting, `/apply`, EU host, trailing
  slash, bad uuid, other hosts, query/tracking `lever-source` ignored); `parseAtsUrl`; marker/embed shapes and
  no overlap with Greenhouse; field map (`specField` for each label/name); dangerous actions classify the
  submit button and never a Next; verification senders.
- Unit `test/unit/metadata/lever.test.ts`: endpoint per host, 200/404/500/garbage → open/closed/unknown.
- Unit challenge: visible vs invisible hCaptcha (page-script test alongside the reCAPTCHA ones).
- Unit `mock-ats-server.test.ts`: lever served and accepted.
- Integration `test/integration/lever.test.ts` (Chromium, fixture server, real engine + guard, dry-run):
  apply/multi/validation/embed fixtures each reach `review` with the mapped fields filled and the custom
  required question → needs-input then review after `--answers`; consent left blank and listed; wall →
  `blocked:account-required`; visible hCaptcha → `blocked:captcha` (exit 20); submit never clicked (fixture
  click log, no POST); detect: Lever URL + Greenhouse DOM → mismatch.
- Integration `mock-ats-flow`/e2e: a Lever flow through the CLI: submit + code + one submission, no leak.
- Existing resolver/board tests updated where `lever` moved from "no driver" to a target.
- Full suite + `npm run check`.

## Risks

- Lever's real markup differs from what I expect → selectors come from the live capture, not memory; the
  driver fails loudly (no fields → error) rather than filling nothing.
- `form#application-form` is shared with Greenhouse → Lever's marker requires a Lever-only ancestor/hook;
  detect tests assert no cross-match both ways.
- Adding a `DetectableAts` ripples through exhaustive records (markers, metadata providers, mock flows,
  scaffold) → let `tsc` enumerate them.
- Location autocomplete and resume upload may need widget hooks; keep them small and tested on shims.
- Live posting may show a visible hCaptcha → recorded as `blocked:captcha`, which is an acceptable outcome.
