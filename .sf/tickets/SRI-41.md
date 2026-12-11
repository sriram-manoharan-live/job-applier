# SRI-41 — Optional ATS metadata hints

## Approach and files

- Add `JobHints` to `src/types.ts` and expose `getJobHints(target, client?)` from `src/metadata/index.ts`. Use `true | false | "unknown"` for `open` and a consistent `expectedQuestions` array of labels with required flags and source categories. Include optional Workday resume-parsing and questionnaire hints. SRI-45 will consume this API before browser launch.
- Use SRI-37's shared `defaultHttpClient()` and inject an `HttpClient` in tests. Make HTTPS GET requests to the provider endpoints, enforce public-address lookups and restrict redirects to the endpoint origin. Let the HTTP client handle spacing and timeouts. Disable 429 retries so a 429 yields unknown at once; the client still holds the host back. Return unknown with an empty array for unsupported targets, request errors, terminal non-success statuses, malformed JSON or invalid provider payloads.
- In `src/metadata/greenhouse.ts`, request the resolved board token and job ID with `questions=true`. Verify the response identifies that posting and validate its question list. Collect labels from `questions`, optional `location_questions`, optional `compliance` and optional `demographic_questions.questions`. Keep source categories so downstream callers can distinguish demographic and compliance questions. [Greenhouse Job Board API](https://docs.greenhouse.io/job-board.html#retrieve-a-job)
- In `src/metadata/ashby.ts`, fetch the org board and match the exact job ID and org from the documented posting URLs. A matching entry with `isListed: true` confirms availability. Missing or unlisted entries yield unknown because a direct link may still work. [Ashby Job Postings API](https://developers.ashbyhq.com/docs/public-job-posting-api)
- In `src/metadata/workday.ts`, derive the host, tenant, site and full posting path from the resolved Workday target. Reuse the resolver's Workday path parsing in `src/resolve/ats-url.ts` if extraction is needed, preserving the existing `AtsTarget` contract. Strip locale and recognized application suffixes, retain path segments, and build `/wday/cxs/{tenant}/{site}/job/{path}`. Require a boolean `canApply` and extract optional `includeResumeParsing` and `questionnaireId` after verifying their placement and types against the saved payload. Explicit `canApply: false` reports closure.

## Tests

- Save sanitized response fixtures in `test/fixtures/metadata/` for jobs 1 (Lyzr), 3 (Ordergroove) and 6 (Workday), using the public endpoints referenced in `.sf/scope.md`. Assert request URLs and parsed hints in `test/unit/metadata/`, including labels from all four Greenhouse groups, exact Ashby matching and Workday open, closed and optional-field variants.
- Cover malformed JSON and payloads, absent optional groups, unmatched or unlisted Ashby jobs, unsupported or invalid targets, network failures, challenge errors and terminal 429. Use a real `createHttpClient` over fake fetch with fake timers and assert that repeated metadata requests to the same hostname start at least 2,000 ms apart. Preserve resolver regression coverage if URL parsing is extracted.
- Run `npm run check` for type checking, lint and 100% per-file coverage. Verify new fixtures with SRI-31's PII scan and existing gitleaks gate.

## Risks

- Public jobs can expire and Workday can rate-limit captures. No saved responses for these jobs are checked in. Prefer successful captures from the cited endpoints. If a capture is unavailable, document fixture provenance and any use of representative data instead of presenting it as a captured response.
- Schema drift should degrade to unknown. Keep raw payloads and unrelated listing data out of fixtures and logs.
