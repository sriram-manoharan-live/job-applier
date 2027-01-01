# SRI-99 live dry runs (R54), 2026-12-20

One dry run per portal against a current public posting found on the employer's or agency's own careers board (CEIPAL:
its own public sample portal, the only CEIPAL portal found with openings). Profile: a synthetic dummy (reserved
`example.com` identity, dummy resume), headless, `--json`, never `--live`. Screenshots and step logs stay local under
`~/.job-applier-live/sri-99/applications/<appId>/` (outside the repo, `chmod 700`); none are committed.

| Portal | Posting (host and kind) | Outcome | Screenshots | What stopped it |
| --- | --- | --- | --- | --- |
| Zoho Recruit | `<agency>.zohorecruit.com/jobs/Careers/<id>/<slug>` (staffing agency's board) | `review` | 4 | Cookies declined, "I'm interested" opened the form; names, email and mobile filled. Its salutation and country-code pickers, and Zip/City/State (each label used twice), are left to the candidate. |
| Manatal | `www.careers-page.com/<company>/job/<id>` (recruiter's board) | `needs-input` | 2 | Full name, email and phone filled by their untied labels; the tenant's own question (an external form to complete) asked of the candidate; the terms box left to them. |
| Comeet | `www.comeet.com/jobs/<company>/<uid>/<slug>/<uid>` (software company's board) | `needs-input` | 2 | "Apply for this job" opened Comeet's frame and the walk followed it there: names, email and resume filled; the tenant's licence question asked; phone read back reformatted by its country picker (left to check). |
| Freshteam | `<company>.freshteam.com/jobs/<id>/<slug>` (startup's board) | `blocked: challenge` | 3 | The form opens only from "Apply Now", which the guard refuses by its name (R15); the run says so. (Its reCAPTCHA would stop it next, R18.) |
| Paycom | `www.paycomonline.net/v4/ats/web.php/portal/<key>/jobs/<id>` (sports and real-estate group) | `blocked: account-required` | 4 | Apply opened "Save your application": legal names and email (twice) typed; the guard refused Continue To Application (`create-account`). Phone read back reformatted (left to check). |
| Paycor | `recruitingbypaycor.com/career/JobIntroduction.action?clientId=…&id=…` (family entertainment parks) | `needs-input` | 2 | The URL rule went straight to SubmitResume: names, email, address, city, postal code and resume filled; the age-classification question asked; reference and work-history repeats and the privacy acknowledgement left to the candidate. |
| ClearCompany | `apply.clearcompany.com/<company>?jobId=<uuid>` → `<company>.clearcompany.com/careers/jobs/<uuid>/apply` (logistics group) | `needs-input` | 2 | Names, email twice and mobile filled; the text-message consent left alone; the "other positions" question asked. "I Already Have An Account" never pressed. |
| ApplicantPro | `<company>.applicantpro.com/jobs/<id>` (office furniture dealer) | `blocked: account-required` | 2 | "Continue with email" opened the identity card; the email was typed and the guard refused Continue (`create-account`), so no code was asked for. |
| Bullhorn | `<agency>/jobs/#/jobs/<id>` (staffing agency's open-source career portal) | `blocked: challenge` | 1 | Recognised by its page (no URL rule); its "APPLY NOW" opener is refused by the guard by its name, and the run says so. |
| CEIPAL | `acme.ceipal.com/careers_v3/index.html` (CEIPAL's public sample portal) | `blocked: challenge` | 1 | Recognised by its page; the guest form opens only from "Apply Now" (refused by name); "Easy Apply" (an account) is never used. |

## No submit, account or code actions

Every step log was checked (`grep '"browser-action"' steps.log`). The only browser-action entries are
`Dangerous action refused in dry-run`: Paycom's Continue To Application and ApplicantPro's Continue (`create-account`),
and Freshteam's "Apply Now" (`submit`, by its name). There is no `audit.log` in the home, so nothing was submitted. No
account exists and no code was asked for.

## Found live and fixed in this ticket

- Zoho Recruit renders its form after a skeleton, and an empty page read as review: the kit learned `ready` (wait for
  the application to show, before and after opening it) (integration test with a late form).
- Paycom's posting renders seconds after its shell, past detection's deadline: its markers include the shell
  (`#Portal_configurations`, its career-portal stylesheet) and the walk waits for its Apply (`ready`).
- Bullhorn's real opener is `button[data-automation-id="apply-button"]` reading "APPLY NOW"; Freshteam's and CEIPAL's
  read "Apply Now". The guard refuses that wording in every mode (it cannot tell opening a form from sending one), so
  those three stop with an explanation instead of reading a closed form as review (`kit/gated.ts`, integration tests).
- CEIPAL's guest form is `form#application_form`, which a legacy Greenhouse marker also matched (detect test).
- Detection forgot an embed slot it had seen when the last, short scan before the deadline missed it (21 ATSes to scan
  on a loaded machine): slots seen on the same URL are kept (existing detect test).

## Follow-ups (not done here)

- SRI-209: a narrow, driver-declared guard exception for in-page "Apply Now" openers (Freshteam's `a[href="#applicant-form"]`,
  CEIPAL's modal link, Bullhorn's apply button), so those three can be filled; the guard is R15's and stays unchanged here.
- SRI-210: phone fields with country pickers or masks (Comeet, Paycom, Paycor, Zoho Recruit) read back reformatted: national
  format for those widgets.
- SRI-210 also: Zoho Recruit's salutation picker and its repeated address labels.
