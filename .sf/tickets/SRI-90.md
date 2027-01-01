# SRI-90 — Workable driver [R49]

## Approach and files

1. Find a current posting through an employer’s careers page. Use `apply capture` to identify stable Workable form, question, review and button selectors. Sanitize the capture under `test/fixtures/workable/`, remove vendor scripts and scan for PII. Derive deterministic multi-page, validation-after-Next, delayed resume parsing and account-wall variants with local shims.
2. Build `src/drivers/workable/{spec,index}.ts` on SRI-80’s `defineSpec`, `defineDriver` and default walker. Resolve only apply.workable.com/<company>/j/<shortcode> with optional /apply and trailing slash to the same application, preserving shortcode case. Wire `src/resolve/ats-url.ts`, `src/detect/markers/`, types, state schema and exhaustive registries. Check `destination-ats.ts` so unsupported paths remain safe.
3. Upload the resume, wait for parsing and reconcile conflicting values against the profile before review (R13). Use kit mappings for contact fields and labels for custom questions and EEO. Surface unanswered required questions and leave consent to the applicant. Guard submit, sign-in, creation and verification separately from Next. Scope verification senders to Workable.
4. Keep the public single-page path account-free unless a wall appears. Exercise a conditional account step locally in `test/mock-ats/{server.ts,harness.ts,public/mock.js}`. Reuse kit confirmation, Keychain and mail handling with test substitutes. Gate final submission independently.

## Verification and risks

- Tag tests `[R49]`. Unit-test URL variants, spoofed hosts, marker collisions, field mapping, senders and action classes. Run `npm run check` with 100% coverage.
- Chromium integration tests must reach review on single, multi and validation fixtures, verify delayed autofill corrections and needs-input recovery, and prove a filled wall stops at `blocked:account-required`. Assert zero submit, account or code actions across dry runs. Verify confirmed local mock creation, code entry and exactly one submission.
- In QA repeat a live dry run with dummy data. Keep screenshots and logs local, record the posting source, outcome and evidence paths, and check logs for forbidden actions. Record expired postings or CAPTCHA honestly and never bypass a challenge.
