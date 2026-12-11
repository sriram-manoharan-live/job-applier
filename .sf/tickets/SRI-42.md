# SRI-42 — ATS URL resolver

## Approach

- Export `resolve(url)` from `src/resolve/index.ts` with an injectable HTTP client for tests. Return the shared `AtsTarget` from `src/types.ts` on success, or a discriminated blocked/unsupported result. Map the network client's typed challenge to the shared `challenge` reason. Let transport failures surface as errors.
- Put pure direct-URL rules in `src/resolve/ats-url.ts` so SRI-43 can reuse them. Use exact ATS host and path checks. Parse both Greenhouse board hosts, canonical Jobvite apply URLs, and Ashby URLs with or without `/application`. For Workday, preserve tenant, locale, site and full job path in the apply URL, extract the requisition ID from the posting slug, and recognize both requested apply variants. Preserve an explicit apply route and normalize a bare posting to its apply entry point.
- In `src/resolve/index.ts`, use SRI-37's `src/net/` client for public lookups. Inspect `finalUrl` after redirect following and try the direct rules again. Parse only the relevant HTML attributes in `src/resolve/public-page.ts`. Use `gh_jid` plus a Greenhouse embed script's `for` token to construct the board URL, and `p=job/<id>/apply` plus `div.jv-careersite[data-careersite]` to construct the Jobvite application URL. Restrict company-page lookups to those recognized query patterns. For the hackajob job URL, inspect the public page or final redirect for `/talent/login?job=<id>` and return `login-required` without fetching a login link extracted from HTML. Other unknown hosts return `unsupported`.
- Fetch a supplied LinkedIn public job page once, without cookies, credentials, redirects to other LinkedIn pages, or 429 retries. If needed, add a per-request stop policy to `src/net/client.ts` that preserves its existing defaults and shared host gate. Follow a publicly exposed external apply link through the ordinary resolver path, with a guard against re-entering LinkedIn. Map Easy Apply, login gates and missing external links to `needs-employer-link` with a prompt for the employer URL.

## Tests

- Add sanitized response files under `test/fixtures/resolve/` and Vitest cases under `test/unit/resolve/`. Cover all six author inputs and assert complete targets for Ashby, Jobvite, Greenhouse and both Workday URLs, plus `login-required` for hackajob. Stub `fetch` under the real HTTP client for redirect cases and assert the requests made. Direct ATS inputs and unknown hosts should make zero requests.
- Cover LinkedIn external apply, Easy Apply, login and absent or unsafe links, with a request-count assertion for the public page. Cover direct Greenhouse aliases, Ashby without `/application`, Workday suffix variants, malformed URLs and markers, and network challenge handling. If `src/net/` changes, test the single-request policy and existing default redirect and retry behavior there.
- Run `npm run check` for type checking, lint and 100% per-file coverage. Verify the fixtures through SRI-31's existing PII test and `npm run pii-scan` with the new files staged. Keep tests entirely offline.

## Risks

- Public markup can change. Match the expected elements and attributes, handle relative and entity-encoded links, validate schemes and hostnames before following extracted URLs, and reject credential-bearing links. Bound redirect and link-following depth.
- The Workday posting path carries routing information beyond the requisition ID. Test locale and nested location preservation explicitly. Keep fixture HTML minimal and free of copied personal data, cookies and tracking tokens.
