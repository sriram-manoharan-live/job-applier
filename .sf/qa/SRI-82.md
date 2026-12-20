# SRI-82 live dry runs (R49), 2026-12-14

One dry run per ATS against a current public posting found on the employer's own careers board. Profile: a synthetic
dummy (reserved `example.com` identity, dummy resume), headless, `--json`. Screenshots and step logs stay local under
`~/.job-applier-live/sri-82/applications/<appId>/` (outside the repo, `chmod 700`); none are committed.

| ATS | Posting (host and kind) | Outcome | Pages / screenshots | What stopped it |
| --- | --- | --- | --- | --- |
| Paylocity | recruiting.paylocity.com `/Recruiting/Jobs/Details/<id>` (manufacturer's board) | `review` | step 1 of 3; 10 | The tenant's required SMS-consent question, which only the candidate answers (R49). Everything else on the step was filled: names, email, phone, address with its lookup and its state select, county (a saved answer), and the resume the tenant requires first. |
| UKG | recruiting2.ultipro.com `/…/OpportunityDetail?opportunityId=<guid>` (contractor's board) | `blocked: account-required` | sign-in page; 4 | UKG signs candidates in on signin-us.ultipro.com before any application. The dry run typed the email and a placeholder password and stopped; the guard refused the sign-in. |
| ADP | workforcenow.adp.com `recruitment.html?cid=…&jobId=…` (bank's career center) | `blocked: account-required` | name-and-email step; 4 | Apply opened the application (the cookie banner was refused first). Names and email were typed into the step that mails a code; the guard refused Continue, so no code was sent. |
| Dayforce | jobs.dayforcehcm.com `/en-US/<tenant>/<site>/jobs/<id>` (distributor's board) | `needs-input` | Candidate Info; 6 | "Apply without an Account" was taken, the cookie banner refused and its preference center closed unsaved. Contact fields were filled; the tenant's required education and employment history asked the candidate. Repeated Country/State/City labels (address and history sections) were left for the candidate, under the kit's one-label-one-field rule. |

## No submit, account or code actions

Every step log was checked (`grep '"level":"warn"' steps.log`). The only browser-action entries are
`Dangerous action refused in dry-run`: UKG's sign-in (a native form submit, so classed `submit`) and ADP's Continue
(`create-account`). Paylocity's and Dayforce's logs have none. There is no `audit.log` in the home, so nothing was submitted. No account exists and no code was asked for.

## Found live and fixed in this ticket

- The mail reader rejects unanchored code patterns: the payroll specs' patterns are now `^…$` (unit test).
- Paylocity's state select commits on blur: the kit typeahead blurs before reading back.
- Paylocity's Address Line 1 is free text with an address lookup: typed as text by a widget hook.
- Paylocity's "could not use your resume" notice (`apply-page-banner`) was taken for a validation error: dismissed after each page.
- A page's own sign-in (UKG) was ended as `login-required` by the engine's per-step challenge check: a driver's own
  account wall now passes that check (engine test).
- `.g-recaptcha` on ADP's Continue button (invisible reCAPTCHA bound to a button) counted as a visible captcha (challenge test).
- Dayforce's cookie preference center covered the form and read as a final page: closed without saving.
- Stale `data-sf-field` numbers on a hidden step made a selector map hit the wrong field: cleared on each read.

## Left for follow-up (not in this ticket)

- UKG's and Dayforce's sign-in forms post natively, which the guard refuses in every mode, so a live run cannot sign in or
  create the account there yet: it stops and asks the candidate to sign in in the window. The mock ATS exercises the live
  account path with button-driven forms.
- Dayforce: phone fields with an input mask read back differently from what was typed; and duplicate section labels
  (Country/State/City in address, education and employment) need section-scoped matching.
- Paylocity shows field errors in `.type-footnote.show` without `aria-invalid`, which the walker does not read.
- Application pages behind UKG's and ADP's sign-in were not seen live (no real account was created). Their fixtures are
  synthetic in each portal's conventions; SRI-91's live QA should confirm them.
