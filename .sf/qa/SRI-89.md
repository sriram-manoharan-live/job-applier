# SRI-89 live dry runs: SAP SuccessFactors (R49), 2026-12-20

Mode: dry-run with the synthetic dummy profile (`dummy: true`, reserved `example.com` identity, dummy resume), headless, one
run per posting. Each posting was found on the employer's own public career site (a hosted site's XML job feed, and an RMK
site's job page) and was open on the day. Screenshots and step logs stay local under
`~/.job-applier-live/sri-89/applications/<appId>/` (outside the repo, `chmod 700`); none are committed.

| Posting (host and kind) | Outcome | Screenshots (local) | What stopped it |
| --- | --- | --- | --- |
| career10.successfactors.com `career?company=<id>&career_job_req_id=<n>` (pharma manufacturer's hosted site) | `blocked: account-required` (exit 20) | `d229b6ac…/screenshots/01-account.png`, `02-account-blocked.png` | The posting's Apply (a page step) opened the sign-in. The run typed the dummy email and a placeholder password, then the guard refused Sign In. The tenant's reCAPTCHA and its cookie banner were left untouched. |
| career41.sapsf.com `career?company=<id>&career_job_req_id=<n>` (storage maker's hosted site, `sapsf.com` host) | `blocked: account-required` (exit 20) | `ebc9ddbd…/screenshots/01-account.png`, `02-account-blocked.png` | The same as above, on a tenant with no captcha. |
| `<co>careers.com/job/<title>/<id>-en_US/` (the same employer's RMK site on its own domain) | `blocked: account-required` (exit 20) | `2fe22c69…/screenshots/01-fill-blocked.png` | Detection read the RMK page as SuccessFactors. The run stopped before Apply Now, which it never presses, and the message names the two ways on. |

## No submit, account or code actions

Each `steps.log` was checked with `grep -ciE 'submit|create[-_ ]?account|sign[-_ ]?(in|up)|verif|send|sent|password'`
(3, 3 and 1 matching lines) and by reading its `"level":"warn"` lines. Every match is a refusal or the blocked message,
never an action:
- `sign-in: Dangerous action refused in dry-run` (both hosted runs);
- the account-required message, which says the run "never signs in, creates an account or asks for a code";
- the RMK stop, which says the tool never presses Apply Now.

There is no `audit.log` in the home, so nothing was submitted. No account exists, and no code was asked for. The
create-account form, its data privacy statement and the application behind the sign-in were not touched live.

## Found live and fixed in this ticket

- **Password policy.** SuccessFactors takes 18 characters at most, enforced by page script; the field itself allows 99.
  - Generated passwords now honour a spec cap: `account.passwordLength` and `generateTenantPassword(length)`.
  - The dry-run placeholder is cut to the cap.
  - Unit and browser tests cover both.
- **Native-post page steps.** The posting's Apply, Sign In and Create Account all post `#careerform` natively. They are the
  driver's `formNavigation` page steps, so the guard still classes Sign In and Create Account as account actions and a dry
  run refuses them.
- **Captcha on the account form.** Some tenants put a reCAPTCHA on the sign-in. The engine's per-step challenge check used
  to end the run as `captcha` there. A captcha on the driver's own account form now belongs to the account step, which
  never solves it:
  - a dry run stops at `account-required`;
  - a live run stops and asks the candidate to sign in in the window.
  - An engine test confirms the old code failed it.
- **RMK Apply Now.** On an RMK site, Apply Now is not a plain link. Its page script posts the job to the employer's site,
  then a form to the hosted sign-in, and loading its href alone lands on the job search. The first live run, which loaded
  the href, ended on that search page. The driver now stops at the RMK posting instead (decision below).
- **Data privacy statement.** The create-account form's statement opens in a dialog, not a checkbox. The kit's account
  step learned `consentAccept`: after the candidate's yes, it opens the statement and presses its Accept. Country is a
  select and is filled as one.

## Decisions and follow-ups (not in this ticket)

- **RMK sites stop at Apply Now.** "Apply Now" reads as sending to the guard (R15), and its hand-off is page script that
  posts data. Pressing it would mean a new guard exception for every driver. The run stops at `account-required` and
  tells the candidate to press it in the window, or to use the hosted link. A narrowly scoped hand-off allowance in the
  guard is a follow-up for review.
- **Sign-in and create-account behind native posts.**
  - The posting's Apply, Sign In and Create Account are page steps, so a live run can sign in and create the account on
    tenants without a captcha.
  - Neither was exercised live, since no real account was created. The mock ATS runs the whole live path: account,
    statement, mailed code, consent asked once, R17 submit.
  - The create form's Country/Region Code select is not filled, since the profile has no dialing-code field. A tenant that
    requires it will show an error after Create, which the run reports.
- **Application page not seen live.** The application page behind the sign-in, the application's statement dialog and the
  OTP container's contents are synthetic in the fixture, in SuccessFactors' conventions. SRI-91's live QA should confirm
  their selectors.
