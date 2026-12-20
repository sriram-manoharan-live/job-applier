# SRI-83 — BambooHR, Rippling, Recruitee and Teamtailor

## Approach and files

1. Find a current posting per vendor through an employer’s careers page. Use `apply capture` to build sanitized snapshots in `test/fixtures/<ats>/`. Derive multi-page and validation-after-Next cases from those snapshots. Scan all new fixtures for PII before staging.
2. Extend `src/types.ts`, `src/state/schema.ts`, `src/resolve/ats-url.ts` and `src/detect/markers/`. The destination classifier already knows all four hosts. Match tenant BambooHR /careers/<id>, ats.rippling.com/<company>/jobs/<id>, tenant Recruitee /o/<slug> and tenant Teamtailor /jobs/<id>. Require distinctive Teamtailor DOM evidence on custom domains to avoid claiming unrelated jobs pages.
3. Add `spec.ts` and `index.ts` under each vendor in `src/drivers/`. Follow Lever and merged SRI-80’s defineDriver, conservative fill and R47 walker. Map fields, questions, navigation, review and account walls. Classify dangerous controls separately from Next, scope verification senders and use the gated submitter. For account flows reuse Workday’s confirmation, Keychain and mail-provider path.

## Tests and risks

- Tag tests [R49]. Cover positive and misleading URLs, DOM markers, fields, sender matching and button classes in unit tests. In Chromium verify guest fixtures reach review, including recovery after Next validation. Assert filled account walls stop at `blocked:account-required` and dry runs log no submission, account creation or code action.
- Extend `test/mock-ats/{server.ts,harness.ts,public/mock.js}` and integration tests for all four flows. Exercise confirmed account creation, email code entry and a single final submission only on local mocks. Check refusal leaves the account untouched.
- Run `npm run pii-scan`, `npm run check` with 100% coverage and `npm run e2e:mock`. Repeat a live dry run per vendor while postings remain open. Keep outcomes, logs and screenshots local, verify no dangerous actions and record any live blockers.
