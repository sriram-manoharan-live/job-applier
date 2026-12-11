# SRI-34 — Gmail verification-code reader via Orca Gmail

Depends on SRI-30 (merged; `src/log/` provides structured logging and runtime sensitive-value
redaction). Scope R21/R22. Implement only the reusable email reader; SRI-51 will wire it into
submission.

## Approach

- Add `src/email/` with a typed public result for either a code or a link-only message. Keep the
  adapter independent of browser and submission code.
- Invoke `orca gmail search` and `orca gmail read --json` using `node:child_process.execFile`
  (never a shell), with an injectable executable path and narrow process seam for deterministic
  tests. Build the Gmail query only from the ATS sender allowlist: `from:(<sender>) newer_than:1d`.
- Parse Orca's JSON response and filter results again in-process: sender must exactly match the
  allowlist and received timestamp must be later than the triggering timestamp. Treat command,
  parse, and malformed-message failures as non-matches; never include body text in errors or logs.
- Accept a code only when an anchored, per-ATS regex matches the expected wording. Do not scan
  arbitrary body text for digit strings; this prevents unrelated or injected text from supplying
  a code. If no code matches but an allowed, timely message contains a verification link, return
  only `{ kind: 'link', sender, subject }`; do not fetch or follow the URL.
- Poll using exponential backoff for at most three minutes. Inject clock/sleep functions for
  tests; on expiry return `{ kind: 'ask-candidate' }`. Return only the code for successful code
  matches.
- Use the existing logger API for safe diagnostics if logging is needed. Never log or persist
  message bodies, and avoid returning bodies, URLs, or unrelated message metadata.

## Files

- `src/email/reader.ts` — polling, filtering, extraction, result types, and injectable runtime
  dependencies.
- `src/email/orca.ts` — `execFile` adapter for Orca Gmail search/read and JSON parsing.
- `src/email/index.ts` — public exports.
- `test/unit/email/reader.test.ts` — sender/time/wording filtering, link-only result, polling and
  timeout behavior, and body-log redaction.
- `test/unit/email/orca.test.ts` — executable injection, argument boundaries (no shell), and
  command/JSON failures.
- `test/fixtures/orca` — fake executable script and synthetic RFC 2606 mail fixtures, with no
  real personal data.

## Tests

- Fake Orca returns the CLI's `threads[].ref` / `messages[].{from,at,body}` shape with a code from
  an allowlisted sender received after the trigger; reader returns only that code. Timestamp
  normalization accepts ISO values and epoch seconds or milliseconds.
- Reject non-allowlisted senders, messages at/before the trigger, malformed output, and code-like
  strings outside the anchored expected wording (including prompt-injection text).
- Link-only mail returns sender and subject without exposing or fetching its URL.
- Fake timers verify exponential polling stops at three minutes with `ask-candidate`.
- Assert message bodies and command error text never appear in public results; the reader has no
  logging or persistence path. Cover `execFile` arguments and failures without a shell.
- Meet 100% per-file coverage for all new `src/**` files; run `npm run check`.

## Risks

- Orca Gmail's local CLI JSON contract uses `threads[].ref` and `messages[].{from,at,body}`;
  normalize it in the adapter and reject incomplete records.
- ATS wording and sender configuration are not yet centralized. Keep each allowlist entry paired
  with its anchored regex and make missing/invalid configuration fail closed.
- Gmail search is a coarse server-side filter; always re-check sender, timestamp, and wording
  locally. Never trust the query alone.
