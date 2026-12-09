# Adversarial review resolution

- Preserve unreferenced thread rows with unique fallback keys so later replies cannot erase a code-bearing message.
- Reassemble only contiguous message body fragments with consistent offsets and lengths; partial or malformed fragments remain unusable.
- Pair link sender and subject from the same validated message; thread-level fallback subjects do not produce link results.
- Require a configured full-body verification-link pattern and continue scanning all messages for codes before returning a link.
- Reject malformed multi-mailbox sender strings and use receipt timestamps rather than the sender-controlled `Date` header.
- Bound Orca pagination with a monotonic deadline; race reader calls against an independent timeout and abort in-flight operations.
- Capture stdout and stderr in the privacy test; no message body, URL, or command diagnostics are returned or logged.
- Make the pagination deadline test deterministic with an injected monotonic clock.
- `npm run check` passes: 246 tests, 100% statements, branches, functions, and lines.
