# SRI-51 — Submission gate, live verification-code flow, audit log and `apply prune`

Builds on merged SRI-45/47 (`run`/`drive` in `src/engine/run.ts`, the review hold via `waitForClose`, `session`
`{id, pid, startedAt, reviewReachedAt, endedAt}` in state, `endSession` on close), SRI-40
(`createSubmitAuthority()` in `src/browser/authorization.ts`, the guard's `consumeAuthorization` seam), SRI-39
(`appendAudit`, `ApplicationStore.prune`, which already keeps `audit.log` and `steps.log`) and SRI-34
(`readVerificationCode`, `createOrcaGmailClient`, fake orca fixtures). Scope R17, R21, Q5, Q9.

What exists: `submit` and `prune` are `notImplemented`. The guard already refuses any submit without a token
from a trusted consumer, but the engine never passes `consumeAuthorization`, so nothing can submit today.
`main` validates `--older-than` as a bare number, which rejects the ticket's `90d`.

## Decisions (made without asking; see Risks)

- **Company name to retype** = `target.boardToken ?? target.tenant` (the employer slug the ATS URL names), else the
  first label of the apply host. Compared case-insensitively after trimming and collapsing whitespace and
  `-`/`_`/spaces; job ID compared exactly (trimmed). A driver may later provide a display name; out of scope.
- **Control channel**: the held review session (the process that keeps the browser open) listens on a Unix socket
  `<home>/run/<first 24 hex of appId>.sock` (dir 0700, socket chmod 0600, removed on close). Short name keeps the
  path under macOS's 104-byte `sun_path` limit. Newline-delimited JSON, one request per connection.
- **Interactive path**: when the hold starts with a non-dummy profile in `live` mode and stdin is a TTY, the session
  prompts on stderr: "Type the company name and job ID to submit, or close the window to finish". It races
  `waitForClose`; closing the window cancels the prompt. A dummy profile or dry-run never prompts.
- **Audit**: every attempt that reaches the gate with a stored application appends one entry: `submitted`, `blocked`
  (refused: dummy, dry-run, mismatch, stale session, no review) or `error` (driver/browser failure). Success writes
  exactly one entry.

## Approach and files

- **`src/types.ts`** — `AtsDriver` gains optional `submit?(ctx: SubmitContext): Promise<SubmitResult>` and optional
  `verificationEmail?: { codePattern: RegExp; linkPattern?: RegExp }` (paired with `verificationSenders` into the
  reader's `VerificationEmailConfig`). `SubmitContext = RunContext & { authorize(target: Locator, operation?:
  string): Promise<SubmitAuthorization> }` — `authorize` mints at most one token (second call throws).
  `SubmitResult = { kind: 'submitted' } | { kind: 'verification-code'; enter(code: string): Promise<SubmitResult> }
  | { kind: 'failed'; detail: string }`. Registry validation unchanged (both optional).
- **`src/submit/gate.ts`** (new, pure) — `checkSubmission({ profile, mode, state, confirmation, sessionId, pid,
  isAlive })` → `{ ok: true } | { ok: false; reason; message }`. Order: dummy profile → "dummy profile never
  submits"; dry-run → "rerun with --live"; finished; no session / `endedAt` set / `session.id !== sessionId` /
  `session.pid !== pid` or `!isAlive(pid)` → "the review session is no longer open"; `reviewReachedAt` null →
  "review was not reached in this session"; confirmation mismatch → "company name and job ID do not match".
  `expectedCompany(target)`, `normalizeCompany`. `pidAlive(pid)` via `process.kill(pid, 0)` (EPERM = alive).
- **`src/submit/session.ts`** (new) — `submitInSession(live, confirmation, io)`: re-loads state, runs the gate,
  creates `createSubmitAuthority()` per attempt, builds `SubmitContext` with the guard created with
  `consumeAuthorization: authority.consume` (the engine now creates its guard with a session authority whose
  `issue` is only reachable here), calls `driver.submit`, records the trigger time just before. Driver without
  `submit` → refuse ("submit in the open window"). On `verification-code`: `readVerificationCode({ senders:
  driver.verificationSenders, ...driver.verificationEmail }, trigger, { client })`; `code` → `enter(code)`;
  `link` → ask the candidate with sender + subject only ("open the email from X with subject Y and click its
  link; the browser stays open"), outcome `needs-input`; `ask-candidate` (timeout / no config) → ask for the code
  through `io` (session TTY, or the remote client over the socket); no answer → `needs-input`. Success: state
  `finished: true`, `lastResult {submitted, submit}`, audit `submitted`. Codes are never logged or stored; added
  to the redactor.
- **`src/submit/channel.ts`** (new) — `openControlChannel(home, appId, handler)` (server, `net.createServer`,
  stale socket file unlinked only after a failed connect, chmod 0600, returns `close()`), and
  `requestSubmit(home, appId, confirmation, ask)` (client). Protocol: client → `{type:'submit', company, jobId}`;
  server → `{type:'ask', prompt}` (client answers `{type:'answer', value}`) … → `{type:'result', outcome}` with a
  `CommandOutcome` minus `hold`. Bounded line size (64 KiB) and request timeout; unknown messages close the
  connection.
- **`src/engine/run.ts`** — keep a session authority; pass `consume` to `createActionGuard`. When the run holds at
  review (`until: 'review'`, headed), open the control channel and, for an interactive TTY with a real live
  profile, start the prompt; both stop in `close()` before `endSession`. `EngineDeps` gains `emailClient`, `io`
  (prompt streams), `isAlive`. The session's live context (page, frame, driver, guard, target, profile, mode) is
  held in a `LiveSession` object passed to `submitInSession`.
- **`src/cli/commands/submit.ts`** — `createSubmitCommand(deps)`: arg must be an appId; load state (unknown →
  error); refuse before connecting if the profile is dummy (audit `blocked`), mode is dry-run, no session /
  `reviewReachedAt` null / `endedAt` set / pid dead (audit `blocked`, "stale session"). Then prompt for the
  confirmation (TTY) or read `--company` and `--job-id` options (non-TTY); `requestSubmit` relays `ask` prompts
  to `context.io`. No live socket → refuse as stale. Exit: `review` (0, step `submitted`) on success, `blocked`
  (20) on refusal, `needs-input` (10) for link/code asks, `error` otherwise.
- **`src/cli/commands/prune.ts`** — parses `--older-than` `<n>d` (or bare `<n>` = days), cutoff = now − n days,
  calls `store.prune`, returns `{ kind: 'review', step: 'prune', message: 'Removed N application(s)' }` with
  `pruned` appIds in the result. Audit log untouched.
- **`src/cli/main.ts` / `src/cli/result.ts` / `commands/types.ts`** — accept `--older-than 90d`; add
  `--company`, `--job-id` (only with `submit`); `submit` requires an appId; `CliResult.pruned?`; USAGE.
- **`src/state/schema.ts`** — `lastResult.step` for submit is `submit`; no schema change otherwise. `src/home/layout`:
  add `run` subdir (0700).

## Tests (100% per-file coverage)

- **Fixtures**: `test/fixtures/generic/submit.html` — form with a Submit button that POSTs to `/submit` on the
  fixture server (recorded in `server.requests`, so "no click" = no POST), then a verification page
  (`verify.html`) with a code input and Verify button posting to `/verify`. Fake driver gains `submit()` (uses
  `authorize` then `guard(click, token)`; on the verify page returns `verification-code` whose `enter` fills and
  clicks verify) and `verificationEmail` matching the fake orca's "Your verification code is: 482691".
  `fake-orca` reused; `fake-orca-link` for link-only.
- **`test/integration/submit.test.ts`** (headed hold is simulated with `waitForClose` stub that resolves on demand,
  temp home under `/tmp` for socket length):
  - AC1: dummy profile → `apply submit <appId>` refused (exit 20), interactive prompt never shown; zero `/submit`
    requests; audit entry `blocked`.
  - AC2: synthetic non-dummy profile, `--live`: wrong company / wrong job ID → refused, no POST; correct → exactly
    one `/submit` POST, state finished/submitted, exactly one `submitted` audit entry; stale session (state pid of
    a child process that has exited) → refused before connecting; session without `reviewReachedAt` refused;
    interactive path through `main` with fake TTY stdin.
  - AC3: verification page receives `482691` via fake orca (`/verify` body); `fake-orca-link` → `needs-input` whose
    message has sender and subject only (no URL/token).
  - AC4: `apply prune --older-than 90d` removes a finished app updated 100 days ago, keeps a recent one and an
    unfinished old one, and `audit.log` is byte-identical.
- **Unit**: `test/unit/submit/gate.test.ts` (every refusal branch, company normalization, `pidAlive` EPERM/ESRCH),
  `test/unit/submit/channel.test.ts` (round-trip, ask/answer, oversize line, timeout, stale socket, 0600 mode),
  `test/unit/cli/submit.test.ts`, `test/unit/cli/prune.test.ts`, `main.test.ts` (option validation).
- `npm run check` and the full integration suite.

## Risks

- **Socket path length** (104 bytes on macOS): short socket names under `<home>/run/`; tests use short temp dirs.
  Fail with a clear message if the path is too long.
- **Gate bypass**: only `submit/session.ts` can call `issue`; the authority is per session and the token single-use;
  the guard already requires a trusted consumer. A test asserts drivers cannot submit from `steps()`.
- **Company-name ambiguity**: slug, not display name; message tells the candidate exactly which name to type
  (shown at review), so this is usable. Follow-up if a driver-provided display name is wanted.
- **PII**: verification codes, confirmations and email subjects pass through redaction; subjects are shown only to
  the candidate on stderr, never logged or stored.
- **No real submission**: all tests use fixtures and synthetic profiles; no real ATS or account is touched.
