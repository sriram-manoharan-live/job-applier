# Adversarial review resolution

- Preserve code messages without a subject; require a non-empty message-scoped subject only for link results.
- Rotate through at most three refs per sender each pass so stalled threads and large first-sender result sets do not indefinitely starve later senders.
- Prefer an exact message subject when thread rows share a fallback ref, and retry transient message-scoped subject lookup failures during the remaining poll window.
- Bound adapter operations below the reader's independent deadline and retain complete messages when later thread pages fail.
- Preserve and reassemble only complete contiguous fragments with stable message refs.
- Bound search work per pass, preserve refs from successful search pages when later pages fail, and use deterministic clock tests.
- Exercise successful message bodies against stdout and stderr; `npm run check` passes: 263 tests, 100% statements, branches, functions, and lines.

## Open Orca contract dependencies

- Sender authentication: installed `orca gmail read --json` exposes the message `From` header but no trusted SPF, DKIM, DMARC, or equivalent authentication result. The allowlist cannot distinguish a spoofed sender without an Orca contract change.
- HTML-only verification links: Orca supplies converted text and strips HTML link attributes, so a URL present only in a button's `href` is unavailable to this reader. Structured message-scoped link metadata from Orca is needed to return that link safely.
- Production sender policies: senders vary by employer even for the same ATS. This ticket exposes an explicit caller-supplied per-ATS policy, but there is no authoritative employer-scoped registry or integration source in this repo to populate concrete values safely.
