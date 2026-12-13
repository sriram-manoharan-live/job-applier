# SRI-57 — Live QA dry runs on the six author test links and selector refresh

Builds on merged SRI-46 (`apply capture`), SRI-48 (Ashby), SRI-50 (Jobvite), SRI-53 (Greenhouse embed),
SRI-51 (submission gate), SRI-56 (Workday account gate) and SRI-79 (multi-page walker). Resolver already maps
hackajob to `blocked: login-required` (`src/resolve/index.ts`). Scope: R31, R19, M7, Q1, Q4.

This is mostly an **operational** ticket: run the CLI for real (dry-run, dummy profile) against six live
postings, record evidence, and fix drift. Code changes happen only where a site has drifted.

## Decisions (taken without asking)

1. **Dummy profile.** `~/.job-applier/dummy/` is empty on this machine. Create `profile.json` (`"dummy": true`)
   and a one-page `resume.pdf` there, with RFC 2606 email (`@example.com`), 555-0100..0199 phone, fictional name
   and address. It lives outside the repo (gitignored home dir), so no PII scan impact. Dummy ⇒ dry-run is forced
   by `isDryRun`, so nothing can be submitted, no account created, no verification email sent.
2. **One run at a time, ≥ 30 s apart, no retries on challenge** (R19/Q4). Headed is default; use `--headless`
   only if no display is available (record which).
3. **On CAPTCHA/Cloudflare** (`blocked:challenge`, exit 20): stop that link, record it, file a follow-up ticket
   (parented to SRI-57) — never retry or evade.
4. **Drift handling threshold.** "Small" = selector/label/automation-id change fixable in a driver's selector map
   plus a fixture tweak within ~1 h. Larger gaps (new flow, new widget type, new ATS behaviour) → follow-up ticket.
5. **Evidence lives in `~/.job-applier/applications/<appId>/`** (screenshots, steps.log); the committed QA record
   (`.sf/qa/SRI-57.md`) lists per-link: ATS, expected, actual status/reason, exit code, local paths, grep result.
   No URLs with query params beyond the public test links, no profile values.

## Approach

1. Create dummy profile + resume (decision 1). `node bin/apply.ts --version`, `npx playwright install chromium`
   if needed.
2. For each link in order 1→6: `node bin/apply.ts <url> --profile ~/.job-applier/dummy/profile.json --json`,
   capture JSON result + exit code into the scratchpad; wait between runs.
3. **Safety evidence:** `grep -RniE 'submit|create-account|createAccount|verif' ~/.job-applier/applications/*/steps.log`
   — expect only guard *refusals* (`GuardStop`/refused) and no performed clicks; record the counts per app.
   If the log format doesn't distinguish refused vs performed, note what the lines say.
4. **PII check of the report:** run `node bin/pii-scan.ts` on `.sf/qa/SRI-57.md` plus a check that none of the
   dummy profile's values appear.
5. **Drift:** for any link not at its expected status, `apply capture <url> --once` with the dummy profile,
   diff against `test/fixtures/<ats>/`, update selectors in `src/drivers/<ats>/selectors.ts` (or Workday
   `selectors.ts`/step files), trim the new snapshot into the fixture, add/adjust the integration test, re-run
   that link live. Run `npm run pii-scan` and `npm run check` (100% per-file coverage).
6. Gaps not fixed here → `orca linear` follow-up tickets with status + local evidence path only.

## Files (expected)

- New: `.sf/qa/SRI-57.md` (QA record: statuses, exit codes, local paths, grep evidence).
- New test: `test/unit/hygiene/qa-report.test.ts` — asserts the committed QA record contains no emails/phones/
  profile-like values (reuses `src/hygiene/pii.ts`) and lists all six links with an allowed status — keeps the
  "ships with tests" rule for an otherwise ops-only change.
- Conditional (only on drift): `src/drivers/{ashby,jobvite,greenhouse,workday}/selectors.ts` + matching
  `test/fixtures/<ats>/*.html` + their integration tests.
- Outside repo: `~/.job-applier/dummy/profile.json`, `resume.pdf`.

## Tests

- `npm run check` (typecheck, lint, vitest with 100% per-file coverage) and `npm run pii-scan`.
- New QA-record hygiene test above.
- Any selector fix ships with a fixture reproducing the drifted markup and an integration test proving the driver
  reaches the expected terminal state on it.

## Risks

- **Live sites change / postings close** (esp. Workday JR-0112177, metadata fixture already has a
  `workday-job-6-unavailable` case). A closed posting → record actual status, file follow-up; not a code failure.
- **Bot challenges / 429** on Workday CXS or Cloudflare on hackajob/Opentrons → exit 20 recorded, follow-up.
- **Headed browser unavailable** in the agent environment → fall back to `--headless`; challenges more likely.
- **PII leaking via screenshots/logs** — they stay under `~/.job-applier`, never committed; the report is scanned.
- **Pre-existing pii-scan failure** on `.sf/replan-1.json` (seen in SRI-56 QA) may make `npm run check` red for
  reasons outside this ticket; if still present, note it and file/point to a follow-up rather than editing it here.
