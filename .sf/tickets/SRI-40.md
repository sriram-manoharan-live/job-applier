# SRI-40 browser implementation plan

Build on the merged SRI-29 home layout and atomic writer, SRI-30 structured logger, and SRI-35 loopback fixture server and Chromium harness. Reuse `ActionClass`, `ActionMatcher`, `RunMode`, and `BlockedReason` from `src/types.ts`.

## Approach and files

- `src/browser/launcher.ts` launches a persistent Chromium context using `HomePaths.browser`, headed by default, with explicit headless and Chrome-channel options. Use the secured home setup and allocate unique artifact paths under `HomePaths.debug`. Configure HAR only when enabled and start tracing only when enabled. Stop tracing before closing the context and close it on setup or artifact failure. Closing the context flushes HAR. Keep debug artifacts private.
- `src/browser/guard.ts` centralizes every listed browser action. Resolve the target strictly and classify it using role, accessible name, text, native form semantics, and driver matchers. Treat implicit Enter submission, direct form submission, and synthetic activation as guarded actions. Preserve submit precedence when signals conflict, and refuse ambiguous activation instead of classifying it safe. Log a structured warning with the class and reason and throw `GuardStop` before interacting. Dry-run refuses all four dangerous classes even if supplied authorization. Live submit consumes valid authorization immediately before dispatch.
- Define the opaque `SubmitAuthorization` contract around gate-issued identity with single-use state. Bind authorization to the intended submission and consume it synchronously before dispatch so concurrent calls cannot reuse it. Keep the issuer on the R17 gate side of the interface. Use a test-only issuer for fixtures, with production submit failing closed until the gate is wired. A failed dispatch still consumes the token.
- `src/browser/challenge.ts` inspects the current page and its main-document response without navigation or retry. Return typed blocked reasons for CAPTCHA, Cloudflare or 429, login walls, and recognizable unexpected interstitials. Give document-level challenge evidence precedence on mixed pages such as the existing Cloudflare/CAPTCHA fixture. Use scoped DOM signals so ordinary form text and subresource 429s do not block.
- `src/browser/screenshots.ts` captures a PNG buffer with optional full-page capture and writes it via `writeFileAtomic` to the application’s private `screenshots/NN-<step>.png`. Validate the sequence and step as filename components and reject a symlinked screenshot directory.

## Tests

- Add Chromium guard tests using `/generic/form.html` and the existing fixture click counters. Assert logged refusals and zero clicks for dry-run Submit and Create Account, plus coverage for verification and sign-up. In live mode check missing, invalid, mismatched, and reused tokens, and assert a valid token produces exactly one click, including when two calls compete. Exercise safe Next, Add, and dropdown actions in both modes and cover Enter on a form field and the guarded wrapper paths.
- Add a unit test that walks `src/**` and uses the existing TypeScript parser to flag the full prohibited action list outside the single guard file. Cover normal, optional, and static bracket access where applicable, with regression samples for raw click, check, and Enter and negative samples for comments and strings.
- Extend the challenge integration tests with isolated CAPTCHA, login-wall and unexpected-interstitial cases. Reuse injected Cloudflare and 429 documents and assert the exact reason and a single document request per case. Include a normal form and a subresource 429.
- Use fresh temporary homes for headless persistent-launch and screenshot tests. Verify PNG signature, numbered paths, mode 0600, and full-page forwarding. Verify default artifact absence and opt-in trace and HAR output after close under `debug/`. Exercise setup and teardown failure paths. Run `npm run check` and keep the existing 100% per-file thresholds for statements, branches, functions, and lines.

## Risks

- Page content can change between classification and dispatch. Keep both tied to the same resolved element and fail closed on stale or ambiguous targets. The static test enforces the supported action API and cannot prove arbitrary page-script behavior.
- Chrome channel availability varies by machine. Use bundled Chromium for integration tests and verify Chrome option forwarding without requiring installed Chrome in CI.
- Screenshots, traces, and HAR can capture candidate data. Keep them in the private home layout and out of structured logs and tracked fixtures.
