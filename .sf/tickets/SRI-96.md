# SRI-96 — Workday: replace the two dead author test postings (live QA links 5 and 6)

## Problem
SRI-57 live QA: both Workday links (`workday.wd5…/JR-0111903` and `…/JR-0112177`) now show "The page you are
looking for doesn't exist" and end `unsupported` at step `detect` (exit 30). That outcome is correct for a dead
posting, but it means the Workday account gate (SRI-56) was never checked live.

Owner direction (ticket comment, 2026-12-13): do not wait for the author. Find two currently open public Workday
postings on `*.myworkdayjobs.com` ourselves, ideally one with guest apply, record them in the live QA link list,
and rerun the dry runs. Dry run only: stop at the account gate with fields filled. Never create an account and
never submit.

## Approach
1. **Find candidates (read-only).** Query the public CXS list endpoint
   (`POST https://<tenant>.wdN.myworkdayjobs.com/wday/cxs/<tenant>/<site>/jobs`, `limit` ≤ 5, one request per tenant,
   with pauses for R19). Checked in plan: NVIDIA's `NVIDIAExternalCareerSite` answers with jobs "Posted Today". The
   Workday tenant itself returned an HTML maintenance page. Pick postings that were posted in the last few days, from
   **two different tenants**, so one tenant going down does not take out both links.
   - **Guest apply:** for each candidate, open the apply page in the dry-run browser, or run `apply capture <url> --once`
     with the dummy profile, and look for a guest or "apply manually without an account" button on the account step
     (the selector map in `src/drivers/workday/steps/account.ts`). Try at most about 6 tenants. If none offers guest
     apply, both links are account-gated. That is acceptable, and the gap is noted.
   - Record the job id, the tenant and the date checked. URLs carry no query strings, so the hygiene test's no-`?`
     rule holds.
2. **Update the live QA link list.** Replace links 5 and 6 in `README.md` ("Test links provided by the author")
   with the new URLs. Mark them as replacements chosen in SRI-96 on 2026-12-13, with a one-line note that the
   original author postings closed. `.sf/scope.md` stays as it is (historical record).
3. **Rerun the dry runs.** Use `apply <url> --dry-run` with the dummy profile (`dummy: true` forces dry-run). Run headed,
   one at a time, with 40 s between runs (R19).
   - Expected: an account-gated posting gives `blocked:account-required`, exit 20, with the sign-in or create-account
     fields filled and the guarded click refused. A guest-apply posting goes through the guest button, walks the
     steps and stops at `review` with exit 0. The guard never clicks Submit.
   - Safety evidence, as in SRI-57: grep each `steps.log` for submit/create/sign-in/verify, check that
     `~/.job-applier/audit.log` is absent or has no new submission lines, and confirm `dummy: true`.
4. **Write the QA record** `.sf/qa/SRI-96.md` in the SRI-57 format: a result table for links 5 and 6 (expected,
   actual, exit, a local evidence path only, verdict), safety evidence, gaps and follow-ups, AC status and checks.
   No PII, no screenshots and no copied artefacts in git.
5. **Driver drift found by the live run.** If a run fails because of selector drift, handle it the way SRI-57
   decision 4 did. A small fix (one or two selectors in the Workday selector map) ships here with an updated
   synthetic fixture and a regression test, and the dry run is repeated. A larger gap (new step layout, frame or
   flow change) gets a follow-up Linear ticket parented under SRI-91. The mismatch is recorded with that ticket id,
   and is not forced through.

## Files
- `README.md`: links 5 and 6.
- `.sf/qa/SRI-96.md`: the new live QA record.
- `test/unit/hygiene/qa-report.test.ts`: turn the SRI-57 checks into a shared helper (`describeQaRecord(path,
  expectedStatusByLink, …)`), and add an SRI-96 suite for links 5 and 6. A guest-apply link expects `review`,
  pinned in the test.
- `test/unit/resolve/resolve.test.ts`: add both new URLs (job-page form and `/apply` form). They must resolve to
  `ats: workday` with the right tenant, jobId and applyUrl. The old JR-0111903/JR-0112177 cases stay as URL-shape
  fixtures.
- `test/integration/detect.test.ts` / `test/unit/metadata/hints.test.ts`: only if the new tenants show a URL shape
  those tests do not cover yet, for example a different `wdN` or locale prefix.
- Only when drift is fixed: `src/drivers/workday/selectors…`, `test/fixtures/workday/…` and
  `test/integration/workday-*.test.ts`.

## Tests
- **README link list (new):** a unit test parses the README "Test links" list. Links 5 and 6 must be
  `*.myworkdayjobs.com` URLs, must resolve to Workday through `resolve`, must not be the two dead postings, must come
  from two different tenants, and must have no query string.
- **Resolve:** both new URLs resolve to the expected `{ ats, tenant, jobId, applyUrl }`.
- **QA record (SRI-96):** no PII (`scanText`). Rows 5 and 6 each have a status, an exit code and a consistent
  verdict against pinned expectations. Every mismatch has a gap entry with an `SRI-` ticket. Evidence cells are local
  `~/.job-applier/applications/<64 hex>/` paths. Safety grep counts are all 0. AC status is stated.
- **SRI-57 suite:** unchanged in behaviour after the helper refactor.
- **Drift fixes (if any):** a fixture and a regression test per changed selector. The existing Workday tests still pass.
- `npm run check` and `npm run pii-scan` pass.

## Risks
- **Postings close quickly.** Pick recent postings, and record the job id and the date checked. Live QA links are
  inherently perishable. The README note says so, and the README test checks the URL shape, not liveness. No test
  hits the network.
- **No guest apply found.** It is common for Workday tenants to require an account. Cap the search, record the
  outcome, and leave the guest path to the fixture coverage from SRI-56.
- **Cloudflare 429 or a challenge** (seen before on Workday CXS). Keep to few requests with pauses. A challenge in the
  dry run stops with exit 20 and is recorded. Nothing is bypassed.
- **Real employers.** Only the dummy profile and dry-run are used. The guard refuses sign-in, create-account and
  submit clicks. No account, no verification email. A guest-apply walk can save draft data on the tenant through
  Next clicks; that is not a submission, and the walk stops at review.
- **Drift beyond a small fix** turns into follow-up tickets, which keeps this ticket in scope.
