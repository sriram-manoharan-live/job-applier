# SRI-63 — Local mock ATS for end-to-end live-mode tests (R32)

Builds on merged SRI-35 (`test/support/fixture-server.ts`, fixtures, global setup), SRI-40/51 (guard +
`createSubmitAuthority`, `submission/gate.ts` `refusal()`, `submission/session.ts` `attemptSubmit`/`verify`, control
socket, `apply submit --company --job-id`, audit log), SRI-56 (Workday `account` step, `createAccountServices`),
SRI-34/67 (`readVerificationCode`, orca Gmail provider, fake orca), SRI-79 (walker, `apply resume --answers`).

What exists today that matters:
- A dummy profile is forced to `dry-run` in `main`; the guard refuses every non-safe class in dry-run; `refusal()`
  rejects dummy profiles and non-live mode; account services exist only for `live` + real profile.
- **No driver implements `submitApplication`**, and only Greenhouse has `verificationSenders`. The account step
  stops `blocked` on a verify-email page even when a code is available.
- Resolver/detector reject loopback URLs (`publicUrl`), so engine tests inject `resolve`/`detect`/`loadDriver`
  through `createRunCommand(stage, deps)` + `main(argv, out, err, { registry })`. The e2e does the same.

## Decisions (taken without asking, per the stage rules)

1. **The exception is a capability, not a setting.** New `src/browser/mock-ats.ts`:
   - `isLoopbackMockOrigin(url, port)`: true only for `http:` with hostname exactly `127.0.0.1` or `[::1]` (after
     WHATWG parsing, so `2130706433`/`0x7f.1` normalise to `127.0.0.1` and are fine) and `url.port === String(port)`;
     no userinfo. `localhost`, `*.localhost`, `127.0.0.2`, `127.0.0.1.nip.io`, `::ffff:127.0.0.1`, https, other ports
     → false. No DNS lookup ever (names are refused, not resolved). Hard-coded; nothing reads env, config or argv.
   - `createMockAtsGrant(port)` → frozen object registered in a module `WeakSet` (same pattern as
     `trustedConsumers`); `mockOriginOf(grant)` throws for a forged grant. The grant reaches the engine **only** via
     `EngineDeps.mockAts?` (and `createSubmitCommand(deps)`), which only the test harness passes. The shipped CLI
     never constructs one.
   - `confineToMockOrigin(context, grant)`: `context.route('**/*')` aborts every request whose origin is not the
     mock origin (covers redirects off loopback, sub-resources, iframes, form posts after a 30x), and returns the
     count of aborted requests for tests.
2. **Mode stays `dry-run` for the dummy profile.** A run is "mock-live" when `deps.mockAts` is present, the profile
   is dummy, and `target.applyUrl` is on the grant's origin (`mockLive(run)` helper in engine). Then:
   - the guard is created with `mockOrigin: grant`; in dry-run a non-safe action is allowed only if
     `onMockOrigin(element)` holds: the page URL, the element's owner frame URL and **every ancestor frame URL**
     (Playwright `frame.parentFrame()` chain, read after the trial re-classification) are on the mock origin, and the
     in-page `location.origin` of the element's document equals it. Anything else → `GuardStop(kind, 'Dangerous
     action refused in dry-run')` as today. Submit still needs a token from the gate.
   - `refusal()` gains `mock?: MockAtsGrant`: the dummy-profile and `--live` refusals are lifted only when
     `isLoopbackMockOrigin(state.target.applyUrl, port)`; every other R17 condition (session, review reached,
     retyped company + job ID) is unchanged. `LiveSession` carries `mock`; `apply submit` pre-check too.
   - account services are built for mock-live with an **in-memory keychain** (`createMemoryKeychain()` in
     `src/secrets/`) so dummy data never reaches the macOS Keychain, and the browser uses `temporaryProfile: true`.
   - audit entries still record `submitted`; `state.mode` stays `dry-run` (truthful: the profile is dummy).
3. **Verification mail, mock-only allowlist entry.** `VerificationEmailConfig` gains optional `subject` (exact
   match; reader adds `subject:"…"` to the search query and checks the read message's subject). In mock-live the
   engine replaces the driver's `verificationSenders`/`verificationEmail` with `mockVerificationPolicy(address)`:
   sender = the candidate's own address (from `deps.mockAts.mailbox`), subject `[job-applier mock] Your verification
   code`, code pattern `^Your job-applier mock verification code is: ([A-Z0-9]{6})$`. Never active otherwise (unit
   test: real target + grant → driver policy unchanged).
4. **Drivers gain `submitApplication`** (minimal, shared helper `src/drivers/submit.ts`): find the driver's submit
   control on the review page, `authorize(locator)`, guarded click with the token, wait for navigation; if a
   verification-code input (driver selector) appears → `{ kind: 'verification', enter(code, authorize) }` that fills
   the code and clicks Verify with a second token; a confirmation marker → `submitted`; otherwise `failed`. Each
   driver supplies selectors (Greenhouse `#submit_app`, Ashby submit button, Jobvite submit, Workday
   `[data-automation-id="pageFooterNextButton"]` labelled Submit on review). Also needed by SRI-64.
5. **Workday account step: enter the code.** When `verificationEmail(since)` returns `code` and a code input is
   shown, fill it and click Verify (`dangerousActions` class `create-account` for the verify button, so dry-run
   still refuses), then continue as `advanced`. `link` keeps today's Q5 wording; `ask-candidate` keeps `blocked`.
6. **Account creation confirmation** goes through the existing `confirmCreate` prompt; the e2e answers `yes` on a
   scripted TTY `io` (exercises the real prompt).

## Mock server — `test/mock-ats/`

- `server.ts`: `startMockAts({ orca, mailbox })` binds `127.0.0.1:0` only (asserts the address), reuses
  `resolveInside` from `test/support/fixture-server.ts`. Serves `/greenhouse|ashby|jobvite|workday/...` from the
  existing sanitized fixtures, injecting `<script src="/__mock/mock.js">` into HTML responses. Endpoints:
  `POST /__mock/<ats>/submit`, `/__mock/workday/create-account`, `/__mock/workday/sign-in`,
  `/__mock/<ats>/verify`. Submit/create-account generate a fresh `crypto.randomInt` 6-digit code per flow (kept
  in memory, never logged), send it via mail (below), return the verification page; correct code → records
  `{ ats, jobId, fields (keys only), at }` in `submissions[]` and returns a confirmation page; wrong code → error
  page, nothing recorded. `GET /__mock/submissions` for the harness. Bodies capped (64 KiB) and multipart parsed
  for keys only. Also test pages: `redirect-off-loopback`, a page embedding a cross-origin iframe (served by the
  fixture server's `localhost` alias) with a Submit button inside.
- `mail.ts`: `sendCode({ orca, mailbox, code })` = `execFile(orca, ['gmail','draft','--to',mailbox,'--subject',
  SUBJECT,'--body',BODY,'--json'])` then `orca gmail send <draft> --json`; no shell; errors carry no code.
- `public/mock.js` + per-ATS overlay: makes each fixture's Submit post to the mock endpoint, Workday's Create
  Account/Sign In hit the mock endpoints and show a "verify your email" code input + Verify button.
- `test/fixtures/orca/fake-orca-mail` (node script): `draft` writes the message to `$FAKE_ORCA_DIR`, `send`
  marks it sent with a timestamp, `search`/`read` answer from sent messages in orca's JSON shape (authenticated
  sender = mailbox). Offline CI uses it; no network.

## Scripts

- `vitest.config.ts`: new project `e2e` (`test/e2e/**/*.e2e.test.ts`, global setup reused, 180 s timeout).
- `package.json`: `"e2e:mock": "vitest run --project e2e"`, `"e2e:mock:gmail": "E2E_MOCK_GMAIL=1 vitest run
  --project e2e -t gmail"`. The gmail case is `it.runIf(E2E_MOCK_GMAIL)` and needs `E2E_GMAIL_ADDRESS` (the
  connected account; never committed, redacted from output).

## Tests

- **`test/e2e/mock-ats.e2e.test.ts`** (AC1), per ATS (`greenhouse`, `ashby`, `jobvite`, `workday`): dummy profile
  missing some answers → `apply <mockUrl>` exits 10 with pending questions → `apply resume <appId> --answers
  dummy.json` → (Workday: create account, `yes` prompt, fake-orca code read via reader, code entered) → review hold
  → `apply submit <appId> --company … --job-id …` (R17) → code from fake orca → exactly one recorded submission;
  `audit.log` has one `submitted`; a screenshot file per step exists. Writes a step report (statuses + screenshot
  paths, no code values, no bodies) to the e2e output dir.
- **gmail case** (AC3): same Greenhouse flow with real `orca` and `E2E_GMAIL_ADDRESS`; prints the report.
- **`test/unit/browser/mock-ats.test.ts`**: origin table (all accept/refuse cases above), forged grant, port mismatch.
- **`test/integration/mock-ats-guard.test.ts`** (AC2), real Chromium: dummy profile, guard with grant —
  Submit/Create Account/Send code clicks allowed on the mock origin; refused on the fixture server's other port,
  on `localhost:<mockport>`, after a redirect from the mock to the alt origin, inside a cross-origin iframe of a mock
  page, and inside a same-port `localhost` iframe; without a grant always refused; `confineToMockOrigin` aborts
  off-origin requests (fixture server records zero hits). Gate: `refusal()` with grant + non-mock target still
  "dummy never submits"; `apply submit` on a non-mock app refused.
- **Unit**: reader `subject` filter + query; `mockVerificationPolicy` only for mock-live; memory keychain; drivers'
  `submitApplication` (via integration fixtures); Workday account step code entry; mock server endpoints
  (`test/integration/mock-ats-server.test.ts`: bind address, wrong code, body cap, record shape, mail argv with
  fake orca). 100% per-file coverage kept (AC4).

## Risks

- **Weakening the guard** is the main risk: the exception is only reachable with a grant object that no shipped
  code path creates; checks run on every frame in the chain plus a network-level confinement; tests cover each
  bypass the ticket names. Advisor/security stages should scrutinise `onMockOrigin`.
- **Self-sent Gmail**: the reader's authenticated-sender check may treat self-sent mail differently; verify with
  the real run during QA and adjust the fake to match orca's actual JSON.
- **Scope size** (four `submitApplication`s, account-step code entry): kept minimal and shared; follow-up tickets
  for richer confirmation detection if needed.
- **Runtime**: four headless flows; keep e2e out of the coverage gate's critical path if it exceeds ~3 min.
- No real employer, account or submission is touched; all origins are loopback.
