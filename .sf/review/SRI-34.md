- [medium] [src/email/reader.ts](/Users/srirammanoharan/orca/workspaces/job-applier/sri-34/src/email/reader.ts:61) — The deadline is checked only before each polling pass. A slow `search` or `read` can run past the three-minute window and still return a code or link afterward. Check the deadline after each awaited operation and before accepting a result. — Fix: stop processing and return `ask-candidate` once the deadline has passed.
- [medium] [src/email/orca.ts](/Users/srirammanoharan/orca/workspaces/job-applier/sri-34/src/email/orca.ts:85) — `internalDate` is accepted only as a string, then passed to `Date.parse`. If Orca supplies its timestamp as a numeric epoch value, valid mail is silently discarded. The fake executable tests only an ISO string, so they do not establish compatibility with the CLI output contract. — Fix: confirm Orca’s format and normalize supported timestamp representations explicitly; add a fixture for the actual format.
- [medium] [test/unit/email/reader.test.ts](/Users/srirammanoharan/orca/workspaces/job-applier/sri-34/test/unit/email/reader.test.ts:44) — The non-allowlisted and stale-message cases share one client, but the stale message is also rejected as non-allowlisted, so the test never proves the timestamp filter works. — Fix: test a timely non-allowlisted message and an allowlisted message at or before the trigger independently.
- [medium] [test/unit/email/orca.test.ts](/Users/srirammanoharan/orca/workspaces/job-applier/sri-34/test/unit/email/orca.test.ts:27) — The test named for malformed JSON and missing fields checks nonexistent-executable failures instead; malformed JSON and incomplete records are covered elsewhere, but command failures are not verified for nonzero exit or timeout. — Fix: add injected `execFile` cases for command failure and timeout, and assert error output never leaks into diagnostics.
- [low] [test/fixtures/orca/fake-orca](/Users/srirammanoharan/orca/workspaces/job-applier/sri-34/test/fixtures/orca/fake-orca:3) — The fake ignores the supplied search query and read ref and always returns the same message, so the end-to-end fixture cannot catch incorrect query construction or ref handling. — Fix: have the fixture validate arguments and return synthetic messages keyed by the requested ref.

VERDICT: CHANGES

## Resolution

- Enforced the monotonic deadline after each Orca call and before processing each returned
  message; each child process timeout is bounded by the remaining window.
- Normalized ISO strings, epoch-second numbers, and epoch-millisecond strings/numbers, and made the
  fake executable return the CLI thread/message JSON shape.
- Split the sender and timestamp rejection cases so the allowlisted stale message is tested
  independently.
- Added injected process-error and timeout coverage; errors are reduced to a generic message.
- Made the fake executable validate both the Gmail search query and requested thread ref.
- `npm run check` passes (230 tests; 100% statements, branches, functions, and lines).
