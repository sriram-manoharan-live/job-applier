# SRI-85 live dry run: iCIMS (R49)

Date: 2026-12-14. Mode: dry-run, dummy profile (`dummy: true`), headless, one run.
Evidence stays under `~/.job-applier/applications/<appId>/` (`screenshots/`, `steps.log`); nothing here is copied out.

## Posting

Found on the employer's own public iCIMS careers search (`careers-connection.icims.com/jobs/search?ss=1&in_iframe=1`):
`https://careers-connection.icims.com/jobs/11168/sr-solution-architect/job` (open on the day of the run).

## Result

| ATS | Expected | Actual status | Exit | Evidence (local) | Verdict |
|-----|----------|---------------|------|------------------|---------|
| iCIMS (careers-connection) | blocked:account-required, email filled, nothing pressed | blocked:account-required at step `fill` | 20 | `~/.job-applier/applications/49a193c89259f97d811f4ba589b2d21fbe91c4303e1f989d92821a9d5ba8a98b/` (`screenshots/01-fill-blocked.png`) | PASS |

What happened: the resolver read the posting URL as iCIMS and the run opened its apply route
(`…/job?mode=apply&apply=yes`). The hosted page framed the portal (`iframe#icims_content_iframe`), and detection
found the iCIMS login inside that frame. The driver typed the dummy email into the email step. It did not tick
the privacy "I Agree" box, which is the candidate's call. Pressing **Next** was refused by the guard as a sign-in
action. The screenshot shows the portal's "Enter Your Information" page with the dummy email filled in.

## Safety evidence (no submit, account or code action)

`steps.log` has 3 lines: `start`, then the guard's refusal (`sign-in: Dangerous action refused in dry-run`), then
the blocked outcome. The usual grep
(`grep -ciE 'submit|create[-_ ]?account|sign[-_ ]?(in|up)|verif|send|sent|password'`) counts 2 matching lines.
Both are refusals: the guard line and the blocked message, which says the run "never … signs in, creates an
account". Neither is an action. No click reached the portal, no form was posted, and the run never reached the
submission gate. `~/.job-applier/audit.log` has no entry for this appId.

## Capture

`apply capture <apply route> --report --headless` (dummy profile) saved
`~/.job-applier/captures/careers-connection.icims.com/01-report.json` locally. It lists 2 frames. The portal frame
has the fields `Email` (maps to `contact.email`) and the required `I Agree` checkbox, plus the buttons `Next` (advance)
and an hCaptcha attribution close button. The login fixture (`test/fixtures/icims/shims/icims.js`, page `login`) and
`job.html` follow this capture and the page source: the class names, ids, the consent checkbox and the native
`input[type=submit]` Next. The employer, job and text are synthetic.

The capture report's detection verdict read "no known application system". The capture waits only 3 s, and the
hosted page builds its iCIMS frame by script, so the frame was not loaded yet. The apply run waits the full
detection window and found iCIMS. This is a capture timing limit, not a driver gap.

## Not verified live

The pages after the email step (password or new account, emailed code, profile, questions, EEO, e-signature)
need a real candidate account. A dry run never creates one, so those pages are synthetic in the fixtures and
exercised on the mock ATS. The selectors are kept in one place (`src/drivers/icims/spec.ts`, `account.ts`) for
final live QA to confirm, as with Workday (scope Q3).
