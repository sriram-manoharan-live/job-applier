# Adversarial review resolution

- Require complete message bodies for code extraction; snippets and Orca partial-body fragments are marked incomplete and skipped.
- Follow search pages and thread offsets within a monotonic bounded operation window.
- Require a configured full-body verification-link pattern, continue scanning for codes, and read the exact message ref before returning link metadata.
- Reject malformed multi-mailbox sender strings by preserving them as non-matching sender values.
- Prefer receipt timestamps (`receivedAt`, `at`, `internalDate`) and ignore the sender-controlled `Date` header.
- Race client operations against an independent deadline and abort in-flight calls.
- Add fake executable end-to-end coverage, pagination, malformed sender, incomplete body, deadline, no-network, and error-path tests.
- No logging call exists in the reader path; errors remain swallowed and no message body or URL is returned.
- `npm run check` passes: 243 tests, 100% statements, branches, functions, and lines.
