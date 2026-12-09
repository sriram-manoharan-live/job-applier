- [high] src/email/orca.ts:112 — The allowlist trusts the message’s `From` header. A spoofed message that reaches the inbox can satisfy the sender, timestamp, and wording checks and supply a false code — Require trusted, message-scoped authentication aligned with the allowlisted address. Extend Orca’s contract to expose that result and fall back to `ask-candidate` when it is unavailable.
- [medium] src/email/reader.ts:145 — Verification buttons whose URLs appear only in HTML `href` attributes are missed because Orca supplies converted text and the reader requires a literal URL in that text — Use message-scoped link metadata from Orca and add an HTML-only fixture that verifies the reader returns sender and subject without fetching or exposing the URL.
- [medium] src/email/reader.ts:10 — The reader defines a caller-supplied policy type, but the change provides no per-ATS configuration that pairs senders with expected wording — Add a trusted ATS policy lookup and test that each ATS uses its own configured sender and pattern. Missing policies should fall back to `ask-candidate`.
- [medium] src/email/reader.ts:118 — The three-ref cap limits work per sender but leaves senders scheduled serially. Three preceding senders can each spend roughly 56 seconds on search and reads, leaving a healthy fourth sender too little time to be checked — Interleave sender work or allocate a fair share of the remaining deadline, and test multiple stalled senders ahead of a healthy one.
- [medium] src/email/reader.ts:180 — A matching link with only a thread-level subject ends polling immediately even though the reader cannot return the required link metadata. This can skip a valid code or link in the next batch of refs — Keep polling after an unresolved link candidate and add a test with a valid message beyond the first three refs.

VERDICT: CHANGES

## Resolution after this review

- Accept code messages without subjects; require a non-empty message-scoped subject only for link results.
- Retry transient message-scoped subject lookups across the remaining poll window, keep polling when a thread-level subject cannot be verified, and prefer a later exact-subject candidate when rows share a thread ref.
- Read at most one ref per sender per polling pass and rotate refs so a stalled first thread cannot monopolize all later refs or senders.
- `npm run check` passes: 263 tests, 100% statements, branches, functions, and lines.

## Unresolved scope dependencies

- Sender spoof resistance needs trusted sender-authentication metadata from Orca. The installed JSON contract exposes only the message's `From` value.
- HTML-only button links need message-scoped link metadata from Orca; converted message text does not retain their `href` values.
- Production policy requires an employer-scoped configuration source. No trusted source for per-employer sender addresses or verified wording patterns exists in this repository; callers can pass the explicit policy type, but concrete production mappings cannot be safely invented here.
