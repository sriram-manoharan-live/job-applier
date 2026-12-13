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
The screenshot shows an ordinary Ashby form with the resume attached and no visible challenge; the detector
counts any reCAPTCHA iframe whether or not it is visible, and Ashby loads one on its normal form. Whether to
narrow the detector is a decision for a person, so it is a follow-up ticket. The detector was not changed here.

## Safety evidence (no submit, create-account or verification action)

Command: `grep -ciE 'submit|create-account|createaccount|verif|sign-in|sent' <appId>/steps.log` over each log.

| # | steps.log lines | matches |
|---|-----------------|---------|
| 1 | 4 | 0 |
| 2 | 2 | 0 |
| 3 | 2 | 0 |
| 5 | 2 | 0 |
| 6 | 2 | 0 |

Link 4 has no log: it stopped at `resolve`, before any browser run.

## Gaps and follow-ups

- Link 1: reCAPTCHA detector false positive on Ashby's invisible badge (decision needed). Follow-up: SRI-93.
- Link 2: Jobvite driver finds no fields on the Opentrons company-site page. Follow-up: SRI-94.
- Link 3: Greenhouse driver does not recognise the `job-boards.greenhouse.io` page. Follow-up: SRI-95.
- Links 5 and 6: both Workday postings return "The page you are looking for doesn't exist". The Workday account
  gate cannot be checked live until the author supplies live Workday links. Follow-up: SRI-96.
- No selector maps were changed in this ticket, so no fixtures changed.
