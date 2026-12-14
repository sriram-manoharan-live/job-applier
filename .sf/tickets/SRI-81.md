# SRI-81 — Job-board link resolvers (R50)

Indeed, Glassdoor, ZipRecruiter, Dice, Built In, Wellfound, Welcome to the Jungle. Resolve a board
link to the employer's ATS through public redirects and public "Apply on company site" links only.
In-board apply or a login wall stops with `blocked:login-required`. Never log in.

## Context

- `src/resolve/index.ts` already has the R4/R5 pattern: `resolve(url, client)` → `AtsTarget |
  blocked | unsupported`. LinkedIn does one `client.get` of the public page (`credentials: "omit"`,
  `publicOnly`, `retry429: false`, no redirects), extracts apply links (`linkedInApplyLinks`), and
  tries at most 5 distinct candidates through `resolveEmployer` (which parses ATS URLs directly,
  stops redirects at a known ATS, reads `gh_jid` / Jobvite `p=` markers).
- `src/net` gives polite fetching (R19: per-host gate, 2 s interval, 429 backoff) and throws
  `NetError("blocked:challenge")`; the resolver maps it to `blocked:challenge`, and
  `src/cli/result.ts` maps `blocked` to exit 20 (R18). Nothing new is needed there; the board
  fetch uses the same options as LinkedIn, so a 429 is not retried against a board.
- Dependency SRI-80 (driver kit / generic driver) is **not merged yet**. This ticket does not
  need its code: resolvers return `AtsTarget` for the ATSes `AtsName` supports today (workday,
  greenhouse, ashby, jobvite). R49 ATSes (Lever, SmartRecruiters, …) have no driver yet and no
  `AtsName`, so they are *detected* but returned as `unsupported` with a destination (below).
  When their driver tickets land they add a pattern to `parseAtsUrl` and resolution starts
  returning targets with no change here.
- SRI-97 (assisted apply, R52) consumes our `blocked:login-required`. We keep that reason, as
  the ticket says, and put which board and why in `detail`.

## Approach

### 1. Board specs — `src/resolve/boards/`

One small declarative spec per board, one file each plus `index.ts` with the registry:

```ts
interface BoardSpec {
  name: string;                       // "Indeed", shown in detail messages
  hosts: (host: string) => boolean;   // indeed.com + country subdomains, glassdoor.*, …
  jobPage(url: URL): URL | undefined; // canonical public job URL (tracking stripped) or undefined
  alwaysInBoard?: boolean;            // Wellfound: apply is always in-board → no fetch at all
  inBoardApply(html: string): boolean;     // Indeed Apply, ZR 1-Click, Glassdoor Easy Apply, Dice easy apply, WTTJ in-platform apply
  loginWall(html: string, page: URL): boolean;
  applyLinks(html: string, page: URL): Iterable<URL>; // public external-apply candidates, unwrapped
  redirectPath?(url: URL): boolean;   // the board's own outbound redirect endpoint (Indeed /applystart, /rc/clk; Glassdoor /partner/jobListing.htm; ZR /clk …)
}
```

Per board (signals taken from the boards' public markup; fixtures model them):

| Board | Job URL forms | In-board / login signal | External apply |
|---|---|---|---|
| Indeed | `*.indeed.com/viewjob?jk=`, `/rc/clk?jk=`, `/m/viewjob` | Indeed Apply button / `indeedApplyable` | "Apply on company site" → `/applystart` or `/rc/clk` redirect |
| Glassdoor | `glassdoor.*/job-listing/…?jl=`, `/Job/…` | Easy Apply marker | "Apply on employer site" → `/partner/jobListing.htm` redirect |
| ZipRecruiter | `ziprecruiter.com/c/<co>/Job/…`, `/jobs/…`, `/k/…` | 1-Click / Quick Apply | external apply anchor, `/clk` redirect or `url=` param |
| Dice | `dice.com/job-detail/<id>` | Easy Apply | "Apply on company site" anchor / JSON-LD `url` |
| Built In | `builtin.com/job/<slug>/<id>`, city subdomains | "Easy Apply" | "Apply" anchor to employer |
| Wellfound | `wellfound.com/jobs/<id>`, `angel.co/…` | always (in-board, account) | none → `login-required`, **zero requests** |
| Welcome to the Jungle | `welcometothejungle.com/<lang>/companies/<co>/jobs/<slug>`, `app.welcometothejungle.com/jobs/<id>` | in-platform apply / sign-in | external apply anchor / JSON-LD |

Shared extraction helpers (in `public-page.ts`, reusing its safe tag reader `elements()`):
JSON-LD `JobPosting` (`directApply: true` → in-board; `url`/`hiringOrganization.sameAs` are *not*
apply links, only an explicit external apply URL is), anchors/buttons with board markers and
`data-*` URL attributes, and wrapper unwrapping for `url=`, `dest=`, `redirect=` style params.

### 2. Resolution flow — `resolveBoard(url, spec, client)`

1. `spec.alwaysInBoard` → `blocked:login-required` (detail: "<Board> applications happen inside
   <Board> and need its account. Provide the employer's application URL."). No request.
2. Not a recognised job page (search, home, company URLs) → `needs-employer-link` with no
   request, as LinkedIn does.
3. **One** `client.get` of the canonical job page: `credentials: "omit"`, `publicOnly`,
   `retry429: false`, `followRedirect` allowing only same-board hops that are not login paths
   (a redirect to `/login`, `/account`, `/signin`, `/auth` → `login-required`, never fetched).
   Challenge → `blocked:challenge` (exit 20). 401/403 → `login-required`; other non-OK →
   `needs-employer-link`.
4. Page shows a login wall → `login-required`. External candidates first; if none and the page
   shows in-board apply → `login-required`; if neither → `needs-employer-link`.
5. For each distinct candidate (max 5, shared with LinkedIn):
   - Strip tracking (§3) and try `parseAtsUrl` → target, **no request**.
   - Board redirect endpoint → follow redirects with `followRedirect` that stops at the first
     non-board host without fetching it (hop requests to the board's outbound endpoint are
     public redirects, R4, not page fetches; no board body is read). Then treat the stop URL as
     the destination.
   - Employer destination → existing `resolveEmployer(dest, client, true)` (gh_jid, Jobvite
     markers, redirects to ATS) — this is a fetch of the employer's page, not the board's.
   - Still unsupported → remember it as the destination and try the next candidate.
6. Nothing resolved → `unsupported` carrying `destination: { url, ats? }` for the first cleaned
   external URL: `ats` from a new host table of detected-but-not-yet-driven ATSes (R49 list:
   lever, smartrecruiters, workable, icims, taleo/oraclecloud, successfactors, bamboohr, rippling,
   recruitee, teamtailor, jazzhr/applytojob, breezy, personio, gem, dover, pinpoint, ukg/ultipro,
   adp, paylocity, dayforce). `src/engine/run.ts` `resolveUrl` uses it in the unsupported message
   ("…posted on Lever: <sanitized url>. No driver yet."). Logged URLs go through `sanitizeUrl`.

Refactor LinkedIn to use the shared candidate loop (step 5) so both paths keep the same
bounds; LinkedIn keeps returning `needs-employer-link` (R5) and all its existing tests stay green.

### 3. Tracking parameters — `src/resolve/tracking.ts`

`stripTracking(url)`: removes `utm_*`, `gclid`, `fbclid`, `msclkid`, `mc_cid`, `mc_eid`,
`_hsenc`, `_hsmi`, `gh_src`, `lever-source*`, `lever-origin`, `trk`, `trackingId`, `refId`,
`ref`, `src`, `source`, `iis`, `iisn`, `ccuid`, `jobPipeline` and the boards' own click params,
and the fragment. Never removes job identifiers (`gh_jid`, `p`, `jk`, `jl`, `job`, `jobId`, `id`).
Applied to every candidate before matching, and to the board job URL before the single fetch.

### 4. Types

- `ResolveResult` unsupported variant gains optional `destination?: { url: string; ats?: string }`.
- No new `BlockedReason` (ticket names `login-required`).

## Files

- `src/resolve/boards/{index,indeed,glassdoor,ziprecruiter,dice,builtin,wellfound,wttj}.ts` (new)
- `src/resolve/board.ts` (new: `resolveBoard`, shared candidate loop)
- `src/resolve/tracking.ts`, `src/resolve/destination-ats.ts` (new)
- `src/resolve/index.ts` (dispatch to boards, LinkedIn on shared loop, result type)
- `src/resolve/public-page.ts` (JSON-LD + marked-anchor helpers, export `elements`)
- `src/engine/run.ts` (unsupported message names the destination)
- `test/fixtures/resolve/boards/<board>/*.html` (new, hand-built sanitized fixtures: no PII,
  example companies, `*.example` employer hosts, real ATS URL shapes)

## Tests (all `describe('[R50] …')`)

Unit — `test/unit/resolve/boards.test.ts`, `tracking.test.ts`, `destination-ats.test.ts`, using
the existing `offline()` fetch stub with request counting:
- Per board: external-apply fixture → correct `AtsTarget` (one per board, covering Greenhouse,
  Ashby, Workday, Jobvite destinations; at least one via the board's redirect endpoint and one via
  an employer page with `gh_jid`); in-board fixture → `login-required`; login-wall fixture and
  login redirect → `login-required` without requesting the login URL; no-apply page →
  `needs-employer-link`; Wellfound → `login-required` with **zero** requests.
- Request budget: exactly one GET of the board job page per link (assert fetch calls by host);
  no request ever carries cookies/credentials; no redirect into a login path is followed.
- Challenge (`cf-mitigated: challenge`, 429 not retried) → `blocked:challenge`; CLI maps to exit 20.
- Tracking: params stripped, job ids kept; resolved `applyUrl`s contain no tracking params.
- Destination ATS detection for every R49 host → `unsupported` with `destination.ats`.
- Hostile input: malformed/`javascript:`/private-IP/credentialed candidates ignored; candidate cap.
- LinkedIn tests unchanged and green.

Integration — `test/integration/board-resolve.test.ts`: for each board, resolve the fixture link
with the stubbed client, then run the engine with `until: 'detect'`/fill against the existing
Greenhouse/Ashby/Workday/Jobvite fixture ATS pages served by the fixture server, as
`greenhouse.test.ts` does; plus `apply run --until resolve` on an in-board link exiting 20 with
the login-required message.

Coverage 100% on the new files (vitest v8 thresholds already enforced).

## Risks

- **Real markup drift.** Fixtures are hand-built from the boards' public page structure; live
  pages (often Cloudflare-fronted, Indeed/Glassdoor especially) may differ. Live verification is
  deferred to SRI-91 (live dry-run QA); markers are kept few and tolerant.
- **Redirect endpoints count as requests.** Interpreted "one public page fetch" as one HTML
  page per board link; outbound redirect hops are followed only until they leave the board and the
  board body is never read. Documented in code.
- SRI-80 unmerged: possible merge conflict in `src/resolve` / `src/types.ts` at sync_main; kept
  changes additive. `destination` gives SRI-80's generic driver a URL to start from later.
- No real applications, accounts or logins anywhere; tests never touch the network.
