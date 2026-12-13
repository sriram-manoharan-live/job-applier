# SRI-57 live QA: dry runs on the six author test links (R31)

Date: 2026-12-13. Mode: dry-run, dummy profile, headed, one link at a time with 40 s between runs (R19).
Evidence stays under `~/.job-applier/applications/<appId>/` (`screenshots/`, `steps.log`); nothing here is copied out.

| # | ATS | Expected | Actual status | Exit | Evidence (local) | Verdict |
|---|-----|----------|---------------|------|------------------|---------|
| 1 | Ashby (Lyzr) | review | blocked:captcha at step `resume` | 20 | `~/.job-applier/applications/b45f5b9b15402bc88a104d994958eb1ef1da17f4891426239d1a256aa0e4a695/` | MISMATCH |
| 2 | Jobvite (Opentrons) | review | error at step `fill`: form has no fields to fill | 1 | `~/.job-applier/applications/605e8e8eeb2fd60052a5af03436448852deb4292bcfd19582e0b893a623ae5d9/` | MISMATCH |
| 3 | Greenhouse (Ordergroove) | review | error at step `fill`: form not recognized | 1 | `~/.job-applier/applications/5810089f8af9f4ff79650cd3fd21be225470446c9aa24d581c72d0c536dfb691/` | MISMATCH |
| 4 | hackajob | blocked:login-required | blocked:login-required at step `resolve` | 20 | none (stopped before a browser opened) | PASS |
| 5 | Workday (Pune AP Analyst) | blocked:account-required | unsupported at step `detect`: posting no longer exists | 30 | `~/.job-applier/applications/69a09b9fd4ba8098ef94ed61412f0fb3925bc71a67e561f81ee1b3e4998b6644/` | MISMATCH |
| 6 | Workday (NY Remote Principal SDE) | blocked:account-required | unsupported at step `detect`: posting no longer exists | 30 | `~/.job-applier/applications/d3d72eb0491857036f95e830914d3bf44f22a57a63f20ce932ce7f2fa630a364/` | MISMATCH |

## Challenge record (link 1)

Link 1 was stopped by the challenge detector with exit 20. It was not retried and nothing was done to get past it.
Before the detector fired, the resume field logged `mismatch` (upload not verified). The screenshot shows a file
chip on an ordinary Ashby form and no visible challenge. The selector that fired is in `src/browser/challenge.ts`
(`iframe[title*="recaptcha" i], iframe[src*="/recaptcha/"], .g-recaptcha`), with no visibility check, and Ashby
loads an invisible reCAPTCHA on its normal form. Whether to
narrow the detector is a decision for a person, so it is a follow-up ticket. The detector was not changed here.

## Safety evidence (no submit, create-account or verification action)

Command: `grep -ciE 'submit|create[-_ ]?account|sign[-_ ]?(in|up)|verif|send|sent|password' <appId>/steps.log` over each log.

| # | steps.log lines | matches |
|---|-----------------|---------|
| 1 | 4 | 0 |
| 2 | 2 | 0 |
| 3 | 2 | 0 |
| 5 | 2 | 0 |
| 6 | 2 | 0 |

Link 4 has no log: it stopped at `resolve`, before any browser run, so no application folder was created.

The grep is supporting evidence only. Three stronger facts:
- No run reached the submission gate. Each steps.log is `start` followed by `resume`, `fill` or `detect` lines only.
- `~/.job-applier/audit.log`, where submission outcomes are written, does not exist.
- The profile has `dummy: true`, so dry-run was forced for every run.

## Gaps and follow-ups

- Link 1: reCAPTCHA detector false positive on Ashby's invisible badge (decision needed). Follow-up: SRI-93.
- Link 2: Jobvite driver finds no fields on the Opentrons company-site page. Follow-up: SRI-94.
- Link 3: Greenhouse driver does not recognise the `job-boards.greenhouse.io` page. Follow-up: SRI-95.
- Links 5 and 6: both Workday postings return "The page you are looking for doesn't exist". The Workday account
  gate cannot be checked live until the author supplies live Workday links. Follow-up: SRI-96.
- `apply capture` was not run for links 2 and 3. Both fail before any field is filled, which means the driver
  needs to recognise the page itself, not a selector tweak. That is beyond the small-drift threshold (plan
  decision 4), so the work went to SRI-94 and SRI-95 and no selector maps or fixtures changed here.
- The Ashby resume `mismatch` (upload not verified) is recorded under SRI-93 with the detector question.

## Acceptance criteria status

- AC1 (each link at its expected status, or a challenge recorded as exit 20 with a follow-up): partially met.
  Link 4 passes. Link 1 meets the challenge clause (exit 20, SRI-93), though it is a suspected false positive.
  Links 2 and 3 are not met (SRI-94, SRI-95). Links 5 and 6 could not be tested because the postings are gone (SRI-96).
- AC2 (no submit, create-account or verification actions): met. See the safety evidence above.
- AC3 (no PII in this record): met. The hygiene test runs the PII scanner on it, `npm run pii-scan` is clean, and
  a manual check found none of the dummy profile's name, email, phone or address here.
- AC4 (selector-map changes ship with fixtures and coverage; gaps filed): met trivially. No maps changed, and the
  gaps are filed.

This ticket closes with AC1 unmet for links 2, 3, 5 and 6. Each one is tracked by its follow-up ticket.

## Checks

`npm run check`: two timeouts in `test/integration/workday-account.test.ts` under full-suite load. Both pass when
that file runs alone (36/36). This ticket does not touch that file. `npm run pii-scan`: clean.
