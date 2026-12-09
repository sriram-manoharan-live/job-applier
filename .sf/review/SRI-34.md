- [high] src/email/reader.ts:133 — Link-only verification always falls through to `ask-candidate` with the installed Orca CLI because `gmail read --json` supplies a subject only at the response level, and the adapter marks every such subject inexact — Re-read the matched `gmail:msg:` ref and use the subject from that message-scoped response. Test this with a fake executable that mirrors Orca’s output.
- [high] src/email/orca.ts:112 — Orca’s `from` value comes from the message’s `From` header, so a delivered spoof bearing the allowlisted address and exact expected wording can supply an attacker-chosen code — Require trusted sender-authentication metadata alongside the mailbox match and add a spoofed-sender regression test. The current read response lacks that metadata, so this needs an Orca contract change.
- [medium] src/email/reader.ts:102 — Search pagination can consume the entire polling budget before the reader inspects even a first-page match. A later page failure also discards all refs already collected, and the next poll starts over — Process refs as pages arrive or bound pagination per poll and preserve successful pages when a later request fails.
- [medium] src/email/orca.ts:197 — Fragment rows without a message ref are grouped by sender, timestamp, and subject. Two messages can share those fields, allowing the adapter to assemble a body that neither message contained and accept a code from it — Require a stable message ref for reassembly and test that fragments from different messages cannot be combined.
- [medium] src/email/reader.ts:9 — The change adds a config type, but the only sender allowlist and wording patterns are in tests. The ticket’s per-ATS configuration is missing — Add production configuration that pairs each supported ATS’s sender allowlist with its anchored wording regex and test the mapping.
- [low] test/unit/email/reader.test.ts:344 — The privacy test puts its secret marker in mock exception messages and never processes a successful read containing a body — Pass a uniquely marked synthetic body through the adapter and reader, then assert the marker is absent from logger output, stdout, stderr, and the public result.
- [low] test/unit/email/reader.test.ts:268 — The three-minute timeout test replaces sleep, while the fake-timer test covers only a 10 ms window. The requested default-window behavior is therefore untested with the real timer path — Advance fake timers through the default three-minute window and assert the backoff schedule, deadline result, and absence of further polls.

VERDICT: CHANGES

## Resolution after the review

- Resolved the link subject finding by fetching the message-scoped `gmail:msg:` ref when the thread read only supplies a thread subject; if that read fails, the validated link is still handed off with a generic subject.
- Bounded each search pass to 15 seconds and preserve refs already returned when a later page fails.
- Require a stable Gmail message ref to assemble body fragments; unreferenced rows remain separate and unreferenced fragments are ignored.
- Capture stdout and stderr while processing a successful synthetic message body.
- Advance fake timers through the full three-minute polling window and verify polling stops afterward.
- The per-ATS policy remains caller-supplied. Sender addresses vary by employer, so static provider-wide allowlists would not safely represent production senders; this ticket has no authoritative sender registry.
- `npm run check` passes: 251 tests, 100% statements, branches, functions, and lines.

## Open security dependency

- Orca's installed `gmail read --json` response exposes the `From` header and does not expose SPF, DKIM, DMARC, or equivalent sender-authentication results. A spoofed allowlisted `From` can therefore pass the current checks. Resolving this requires an Orca CLI response-contract change to expose trusted authentication metadata. The job-applier reader must not claim this risk is fixed without that upstream contract.
