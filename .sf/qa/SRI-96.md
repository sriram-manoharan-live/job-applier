# SRI-96 live QA: replacement Workday links 5 and 6 (R31)

Date: 2026-12-13. Mode: dry-run, dummy profile (`dummy: true`), headed, one link at a time with 40 s between runs (R19).
Evidence stays under `~/.job-applier/applications/<appId>/` (`screenshots/`, `steps.log`); nothing here is copied out.

The author's two Workday postings (JR-0111903 and JR-0112177) are closed. Two open public postings on two different
tenants were picked from the employers' careers pages with the public job-list endpoint (read-only, one request per
tenant, with pauses): NVIDIA (posted 5 days before) and Salesforce (posted the day before). They are now links 5 and 6 in `README.md`.
Neither tenant offers guest apply: both go to the account page after Apply Manually.

| # | ATS | Expected | Actual status | Exit | Evidence (local) | Verdict |
|---|-----|----------|---------------|------|------------------|---------|
| 5 | Workday (NVIDIA, Senior Software Engineer) | blocked:account-required | blocked:account-required after step `start` (Apply Manually clicked, sign-in page reached, sign-in click refused) | 20 | `~/.job-applier/applications/3417d934b315bd942cc15f53f2d1456047cdb98cb61e692e07e9dc3e7c0359c1/` | PASS |
| 6 | Workday (Salesforce, Senior MTS AI Research) | blocked:account-required | blocked:account-required after step `start` (Apply Manually clicked, Create Account form filled with dummy values, click refused) | 20 | `~/.job-applier/applications/ea10365999390658feaedf5aea7bbe22eef6b0f9c9e021c792be5f72ef88f183/` | PASS |

## What the first run found (fixed here)

The first run on link 5 ended `unsupported` at `detect` (exit 30), although the posting was open. Current Workday
tenants send `/apply` to a "Start Your Application" chooser (Autofill with Resume, Apply Manually, Use My Last
Application) whose root, `applyAdventurePage`, was not a known Workday marker, and the driver had no step for it.
Fix: `applyAdventurePage` is a Workday marker, and a new `start` step clicks Apply Manually only. It never clicks
Autofill with Resume, which would upload the resume. The walker no longer reads the account page right after `start`
as an ended session. Regression tests: `test/integration/workday-start.test.ts`, `test/integration/detect.test.ts`,
`test/unit/workday/steps.test.ts`. The unsupported run is the first screenshot in link 5's folder.

## Safety evidence (no submit, create-account or verification action)

Command: `grep -ciE 'submit|create[-_ ]?account|sign[-_ ]?(in|up)|verif|send|sent|password' <appId>/steps.log` over each log.

| # | steps.log lines | matches |
|---|-----------------|---------|
| 5 | 7 | 2 |
| 6 | 5 | 2 |

The two matches in each log are the guard's own lines: "Dangerous action refused in dry-run" for the sign-in or
submit-class click, and the blocked message saying the dry run never signs in or creates an account. Link 5's log
also holds the first, unsupported run (first 2 lines).

Stronger facts:
- Each run ended on the guard's refusal. No Sign In, Create Account or Submit click went through.
- `~/.job-applier/audit.log`, where submission outcomes are written, does not exist.
- The profile has `dummy: true`, so dry-run was forced for every run.
- Autofill with Resume and Use My Last Application were never clicked (the fixture test pins this).

## Gaps and follow-ups

- Link 5: the NVIDIA account page shows "Sign in with Google", "Sign in with LinkedIn" and "Sign in with email",
  and the email and password inputs appear only after that last button is clicked. The dry run stops at the gate
  with the right status but fills no fields. Follow-up: SRI-119.
- Guest apply was not found on either tenant, so that path stays covered by the SRI-56 fixtures only. It is rare on
  Workday, and a link that offers it can replace link 5 or 6 later.
- Both links are perishable. When one closes, replace it the same way and record the date.

## Acceptance criteria status

- AC1 (two currently open public Workday postings, from `*.myworkdayjobs.com`, recorded in the live QA link list): met.
  Guest apply was not available on either (see above).
- AC2 (dry runs rerun, ending at the account gate with fields filled): partially met. Both reached the gate and ended
  `blocked:account-required`. Link 6 shows the filled form. Link 5 fills nothing (SRI-119).
- AC3 (no account created, nothing submitted): met. See the safety evidence above.
- AC4 (no PII in this record): met. The hygiene test runs the PII scanner on it.

## Checks

`npm run check`: typecheck and lint clean. The full coverage run had one real failure (a step-list message in
`workday-driver.test.ts`, fixed here, 39/39 alone) and two 60 s timeouts in `workday-account.test.ts` under full-suite
load. That file passes alone (the same load flake as in SRI-57). `npm run pii-scan`: clean.
