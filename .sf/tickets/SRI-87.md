# SRI-87 — Oracle drivers [R49]

## Approach and files

1. Find current postings through employer careers pages. Use `apply capture` on public steps, sanitize and scan fixtures under `test/fixtures/{taleo,fusion}`. Document provenance and use clearly labeled local shims for inaccessible steps, multi-page transitions and validation after Next. Never request a real PIN or create an account for capture.
2. Add separate specs and drivers under `src/drivers/{taleo,fusion}` using SRI-80’s `defineDriver`, conservative field maps and R47 walker. Match tenant hosts and paths narrowly (`*.taleo.net/careersection/`, `*.oraclecloud.com/hcmUI/CandidateExperience/`). Wire posting IDs and tenants through `src/resolve/{ats-url,destination-ats}.ts`, DOM confirmation through `src/detect/markers`, and names through types, state schema, metadata and driver registration.
3. Reuse the kit account step for Taleo. Fill dry-run credentials and stop at `blocked:account-required`. Live creation requires confirmation and tenant Keychain storage. Give Fusion a guarded email/PIN step before walking sections. Dry runs stop before sending or entering codes. Use provider mail with verified sender allowlists and scoped code patterns for both drivers. Fall back to manual verification for uncertain senders.
4. Classify account, PIN, signature and final controls explicitly, including ambiguous Continue buttons. Never fill or click e-signatures. Require human completion and the existing submission gate. Extend `test/mock-ats` server, UI and mailbox to exercise actual local requests with synthetic identities.

## Verification and risks

- Tag unit and Chromium integration cases `[R49]`. Cover URL lookalikes, DOM markers, field maps, button classes, sender rejection, confirmation refusal and missing codes. Assert review on ungated/post-verification fixtures, validation recovery without loops, filled account stops and zero forbidden dry-run requests or actions in logs.
- Exercise confirmed local account creation, Keychain double, PIN delivery and entry, manual signature handoff and gated submission against the mock. Run `npm run check` at 100% coverage, `npm run e2e:mock` and `npm run pii-scan` including new fixtures.
- Record a live dry run per portal with URL, date, outcome, screenshots and audited logs kept local. Tenant-specific walls may prevent review. Record the actual stop and verify later steps locally without bypassing the wall.
