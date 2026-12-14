# SRI-65 — Guided real application with the candidate's real profile (R34)

## Context

Most of the machinery already exists on `main`:
- R17 gate and session: `src/submission/gate.ts` (`refusal`), `src/submission/session.ts` (`attemptSubmit`,
  `promptSubmit`, audit on every attempt), `apply submit <appId> --company --job-id`.
- R20 Workday account step with `confirmCreate` (`src/engine/account.ts`), passwords in the Keychain
  (`src/secrets/keychain.ts`, service `job-applier:<tenant-host>`).
- R21 Gmail code reader (`src/email/reader.ts`) used by the account step and by `verify()` after submit.
- R16 review hold: the browser stays open (`src/engine/hold.ts`).
- Loopback mock ATS with real submit, account creation and codes (SRI-63, `src/browser/mock-ats.ts`).
- Profile validation messages already carry paths and types only (`src/profile/load.ts` `formatIssue`).

SRI-64 (owned board) is not merged yet. This ticket does not need its code (no owned-board binding is
involved), so it builds on `main`; `sync_main` will absorb any overlap in `session.ts` / `audit.ts`.

**Deferral (ticket comment, 2026-12-14):** the project is not in interact mode and the owner asked not to wait for
the candidate. The four candidate decisions (real profile in place, job link, needs-input answers, submit
confirmation) and the real run are deferred to the project's final QA (R35 check 4). This ticket ships the code
that makes that run safe and value-free, verified with unit tests and the mock ATS. No real application is
submitted and no real account is created here.

## Gaps this ticket closes

1. **No value-free way to check the real profile.** Add `apply profile check [--role <slug>]`:
   loads the profile through the normal loader, checks the resume file exists, is a regular file and starts with
   `%PDF-`, and prints only: `profile: valid|invalid`, `kind: real|dummy`, issue `path: message` lines (already
   value-free), `resume: ok|missing|not-a-pdf`, counts (`answers: N saved`). Exit 0 when valid and real, non-zero
   otherwise. Never prints names, emails, phones, URLs, file contents or the resume path's basename beyond
   `resume.pdf`-style relative names already in the schema. (AC1)
2. **The Workday create-account prompt prints the profile email.** That console line is read back by the agent
   driving the run, so it would reach chat. Replace it with a masked form (`j…@g…l.com` style, or simply
   "your profile's email address") in `src/engine/account.ts`; same check for any other prompt in the account
   step and in `session.ts` (verification-link message prints sender/subject: sender is the ATS, keep; subject
   can contain the candidate's name → print sender only plus "the verification email"). (AC1, AC3)
3. **The candidate's own click on Submit is not recorded.** Ticket and Q9 allow the candidate to click Submit in
   the open window. Add a review-window watcher (new `src/submission/manual.ts`) started alongside `promptSubmit`
   in a live, real-profile session (and in mock-live for tests): it takes the confirmation baseline of the reviewed
   page, then polls with the same narrow confirmation cues as `src/drivers/submit.ts` (export the
   `confirmations` / baseline helpers instead of duplicating them). When a new confirmation appears and the tool
   has not clicked (`!live.spent`), it marks the session spent (so the tool never clicks afterwards), appends an
   audit entry `submitted` with `by: 'candidate'`, marks the state finished, and records it in the tracker. It
   stops when the window closes or after a tool submission. (AC2)
4. **Outcome in the audit log.** `auditSchema` gains optional `by: 'tool' | 'candidate'` (tool submissions write
   `tool`; old lines without it still parse) and outcome `declined` written when a live, real-profile review
   window closes without any submission attempt. Check every `readAudit` consumer (tracker rebuild, monitor sync,
   portal) treats `declined` as "not sent". (AC2, "record the outcome")
5. **A value-free QA report.** Add `apply report <appId>`: prints the application's ATS, final status, step
   statuses (step name → status, field counts by status, never values or labels' answers), audit outcomes with
   `by` and timestamps, and absolute local screenshot paths. No company name, job title or URL (company-confidential
   details stay out). Output is run through the PII scanner (`src/hygiene/pii.ts`) in tests. This is what the final
   QA posts. (AC4)
6. **Runbook.** `docs/guided-real-apply.md` (linked from README): the candidate's four decisions and how each can
   be declined, the exact commands (`apply profile check`, `apply <url>`, `apply resume <appId> --answers`,
   `apply submit` or own click, `apply report`), Workday confirm + Keychain + Gmail notes, and what may be reported.

## Files

- `src/cli/commands/profile.ts`, `src/cli/main.ts` — `profile check` subcommand and its argument validation.
- new `src/profile/check.ts` — pure check returning a value-free result object.
- `src/engine/account.ts` — masked prompt.
- `src/submission/session.ts` — `by: 'tool'` on audits, start/stop the manual watcher, `declined` on close.
- new `src/submission/manual.ts` — candidate-click watcher.
- `src/drivers/submit.ts` — export the confirmation baseline helpers.
- `src/state/audit.ts` — `by`, `declined`.
- `src/tracker/*`, `src/monitor/sync.ts` — handle `declined` / `by` where audit is read.
- new `src/cli/commands/report.ts`, registry + `main.ts` wiring.
- `docs/guided-real-apply.md`, `README.md`.

## Tests (one or more per acceptance criterion)

- **AC1** unit `test/unit/profile/check.test.ts`: a real-shaped profile with distinctive sentinel values (valid, and
  invalid in several ways: bad email, wrong enum, missing resume, non-PDF resume) → assert results and that the
  CLI output contains none of `stringLeaves(profile)`; dummy profile → `kind: dummy`, non-zero exit. Unit test on the
  masked create-account prompt (no email in output). PII scan over the command output.
- **AC2** e2e on the mock ATS (`test/e2e/…`, using the SRI-63 harness): (a) reach review, the test clicks Submit
  in the page as the candidate would → audit `submitted` `by: candidate`, state finished, tracker `submitted`, and a
  later `apply submit` is refused; (b) tool submit after retyped confirmation → `by: tool`; (c) window closed with no
  submit → `declined`, nothing sent. Unit tests for the watcher (no false positive from a confirmation already on the
  page; stops after tool click) and for audit back-compat parsing.
- **AC3** e2e on the mock Workday flow: confirmation answered `no` → no account created, nothing in the
  (in-memory) keychain, run stops `blocked`; answered `yes` → password stored in the keychain fake under
  `job-applier:<host>`, verification code read through the fake orca Gmail, and no password/code/email in
  `steps.log` or console.
- **AC4** unit `test/unit/cli/report.test.ts`: report for a finished mock application contains statuses, ATS and
  absolute screenshot paths only; no profile sentinel values, company, title or URL; passes the PII scanner.

## Risks

- Manual-click detection relies on generic confirmation cues; a site with an unusual thank-you page would not be
  recorded. Mitigation: report says "not detected — run `apply mark <appId> submitted`" when the window closes
  after the page navigated away from review; `declined` is written only if the review page was still showing.
- Changing the audit schema touches tracker rebuild; keep the field optional and add back-compat tests.
- Merge overlap with SRI-64 (`session.ts`, `gate.ts`); resolved at `sync_main`.
- The real run itself is deferred to final QA; this ticket's QA reports those cases as deferred, never as passed.
