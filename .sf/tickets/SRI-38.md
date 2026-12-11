# SRI-38 macOS Keychain adapter and per-tenant passwords

## Approach and files

- Add `src/secrets/keychain.ts` and export its public API through `src/secrets/index.ts`. Provide an injectable entry factory behind `getPassword(tenantHost)` and `setPassword(tenantHost, pw)`. Pass exactly `job-applier:<tenant-host>` as the service and use a fixed `job-applier` account label because the contract stores one password per host. Callers supply the canonical hostname from the resolved tenant URL. Use the already pinned `@napi-rs/keyring` 2.1.2 `Entry` for production. [Package API](https://www.npmjs.com/package/@napi-rs/keyring/v/2.1.2)
- Load the native binding on first use of the production backend and report unsupported platforms with a fixed message. Return `null` for a missing entry. Surface backend failures with fixed operation-specific messages and omit raw error causes, since an injected or native backend could echo its input. Keep credentials out of state, CLI results, and adapter log events.
- Reuse `Logger.addSensitive` from merged SRI-30 (`9c71edf`). Accept the run logger's `addSensitive` method through the adapter options. Register a password before a write and before returning a successful read. Callers that handle a newly generated password before storing it should register it before logging. Keep account creation and CLI wiring for the downstream ticket.
- Add `src/secrets/password.ts` with `generateTenantPassword()`. Use `crypto.randomInt` for each of 20 characters from an ASCII alphabet of uppercase, lowercase, digits and common symbols. Regenerate any candidate missing a class. This samples uniformly from strings that meet the policy.

## Verification

- Add `test/unit/secrets/` tests with an in-memory keyring that captures service and account arguments. Cover exact service naming on read and write, tenant isolation, overwrite, missing entries, sanitized failures, and registration before a backend write or caller log. Use the real redacting logger and memory sink with synthetic read and write passwords. Assert redaction markers are present and the raw secrets are absent.
- Check all four character classes and minimum length across 1,000 generated passwords. Drive the retry path deterministically in a separate test. Mock the native binding and exercise production wiring, including an unsupported platform, to preserve the existing 100% per-file coverage gate.
- Add one opt-in live Keychain test under `test/unit/secrets/` so it can run without Chromium. Require macOS, `JOB_APPLIER_TEST_KEYCHAIN=1`, and a non-CI environment. Round-trip a generated password with a unique synthetic test hostname and delete only that test entry in `finally` via the native API. Run `npm run check` and `npm run pii-scan` in implementation.

## Risks

- A locked or unavailable Keychain can fail independently of a missing entry. Keep those outcomes distinct and exercise both via the fake. The opt-in smoke test may require access to the login Keychain.
- The existing logger's redactor applies word boundaries and URL cleanup. Treat registration as a backstop and keep secrets out of event construction, errors, state, and results. Use synthetic credentials throughout the tests.
