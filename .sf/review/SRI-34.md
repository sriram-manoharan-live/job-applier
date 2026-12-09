- [high] src/email/orca.ts:112 — The sender allowlist trusts the message’s `From` header. A forged message that reaches the inbox can pass the sender, timestamp, and wording checks and supply a false code — Require Orca to expose a trusted, message-scoped sender identity that can be checked against the allowlist. Fall back to `ask-candidate` when that identity is unavailable.
- [medium] src/email/reader.ts:10 — The reader accepts a caller-supplied policy, but the change supplies no per-ATS configuration pairing approved senders with verified wording — Add a trusted ATS policy lookup, test policy selection, and fall back to `ask-candidate` when a policy is missing.
- [medium] src/email/reader.ts:119 — The reader checks only one ref per sender before sleeping. With the default backoff, even instantaneous calls inspect at most ten refs per sender in three minutes. A newly arrived message can also be skipped when it appears ahead of the saved numeric cursor — Track work by ref and check newly discovered refs promptly within a bounded, fair polling pass. Test both a code beyond the tenth ref and a code inserted at the head between polls.
- [medium] src/email/reader.ts:145 — A verification button whose URL appears only in an HTML `href` is missed when Orca’s text conversion drops the destination — Use message-scoped link metadata from Orca and add an HTML-only fixture that verifies the result contains sender and subject without fetching or returning the URL.
- [medium] src/email/reader.ts:148 — When link candidates share a thread ref, an earlier row with an empty subject can suppress a later row with a usable subject. The replacement condition only checks whether the earlier subject was marked inexact — Prefer any candidate with a nonempty, exact subject over one without usable metadata, and add a regression test with a whitespace-only subject on the first row.
- [medium] src/email/reader.ts:170 — The subject lookup passes the entire remaining poll window to `withDeadline`. A stalled lookup can prevent later refs from being checked. The success path can also return a link after the deadline because it never rechecks the clock after the await — Apply the per-read cap to subject lookups, recheck the deadline before returning, and test both a stalled lookup followed by a valid ref and a lookup that finishes after expiry.

VERDICT: CHANGES

## Resolution after this review

- Track discovered refs and prioritize the newest ref each pass, then scan three refs per sender while rotating across the rest. Tests cover a code beyond the tenth ref and a new head ref between polls.
- Prefer non-empty exact message subjects over whitespace-only or thread-level subjects, and retry bounded subject lookups while rechecking the deadline.
- `npm run check` passes: 263 tests, 100% statements, branches, functions, and lines.

## Remaining integration requirements

- Trusted sender authentication and HTML-only link metadata are not present in the installed Orca JSON contract; safe support needs an Orca contract change.
- Concrete production policies need an authoritative employer-scoped sender and wording source. This repository has no such source, and no policy values were guessed.
