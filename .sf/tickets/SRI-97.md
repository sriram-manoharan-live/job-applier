# SRI-97 — Assisted apply for in-board job-board flows (R52)

Boards: Indeed, LinkedIn, ZipRecruiter, Glassdoor, Dice, Wellfound. The tool never clicks, types, scrapes beyond the
one public page fetch R50 already allows, logs in, or stores board cookies or credentials. It opens the job page in the
candidate's **own default browser** (OS `open`/`xdg-open`/`start`, not Playwright), shows an answer panel in the local
portal, and tracks the application.

## Dependencies as merged

- SRI-81 (board resolvers, R50) is **not merged** and the dependency was removed from the ticket. Only LinkedIn and
  hackajob are handled in `src/resolve/`. This ticket adds the minimum board handling it needs (board detection, one
  public fetch, an "Apply on company site" check for Indeed and LinkedIn, otherwise `in-board-apply`), as a separate
  module so SRI-81 can extend it later.
- SRI-70 (mail monitor), SRI-73 (portal answers editor), SRI-78 (AI drafts), SRI-101/102 (roles, live answers) are merged.

## Approach

1. **Board detection + resolve** — new `src/boards/index.ts`
   - `BOARDS`: `indeed | linkedin | ziprecruiter | glassdoor | dice | wellfound`, with hosts (incl. country
     subdomains, `angel.co` for Wellfound) and mail sender domains.
   - `boardOf(url)`: pure host match.
   - Add `'in-board-apply'` to `BlockedReason` (`src/types.ts`); the blocked result carries `board` and, when the one
     public fetch exposes them (JSON-LD `JobPosting` or `og:title`), `title`/`company` hints for the tracker.
   - `src/resolve/index.ts`: for a board URL, one credential-less public fetch (same `client.get` policy as LinkedIn
     today). Indeed and LinkedIn: look for an "Apply on company site" link (Indeed `applyButtonLinkContainer` /
     external-apply anchors, LinkedIn's existing `linkedInApplyLinks`) and resolve it through `resolveEmployer`; a
     supported ATS → normal flow (unchanged). Otherwise → `blocked:in-board-apply` (`login-required` when the page
     is a login wall, `challenge` handled as today but still with `board` so assisted mode is offered).
   - LinkedIn's current `needs-employer-link` fallback for `/jobs/view/` becomes `in-board-apply` (Easy Apply).

2. **Mode selection** — new `src/assist/mode.ts`, pure: `assistedModeFor(resolveResult, url)` returns the board when
   the result is `blocked:{in-board-apply|login-required|challenge}` on a board URL, else undefined. Used by the engine's
   `resolveUrl` path in `src/cli/commands/run.ts`:
   - TTY: asks "Open the job in your browser and show the answer panel? [Y/n]".
   - `--assisted`: yes without asking (the portal's `POST /api/apply` passes it). `--json`/non-TTY without the flag:
     returns the blocked outcome (exit 20) with `assist: { board }` so callers know assisted mode is available.
   - Accepted: tracker entry is created (step below), the job URL is opened with `openInBrowser(url)` (`spawn` with an
     argument array, no shell; https + board host only; injectable for tests), outcome `kind: 'review', step:
     'assisted'`, exit 0, message with the appId and the portal panel path `#/assist/<appId>`.

3. **Tracker** (`src/tracker/`)
   - `entryAts` gains the six board names (`linkedin` already present).
   - `Tracker.startAssisted({ board, jobUrl, company, title, role })`: appId = sha256(`assisted`, board, canonical job
     URL without query/fragment); idempotent; status `at-review`, event `assisted` (source cli|portal). Company falls
     back to the board's display name, title null — both editable from the panel (`PATCH`-like `POST .../assist/job`).
   - `apply mark <id> applied` (alias accepted by `Tracker.mark` and `POST /api/applications/:id/status`) → `submitted`
     with event type `applied-on-board`, note = board; recorded timestamp. Works for every entry, not only boards.
   - Known limit (same as LinkedIn imports today): assisted entries live only in `tracker.json`; a tracker rebuild
     from application state drops them. Documented, not changed here.

4. **Answer panel** — `src/assist/fields.ts` (pure, fully unit-tested) builds the field map from the effective
   profile for the entry's role: name, email, phone, location, LinkedIn/GitHub/portfolio links, work authorization,
   sponsorship, years of experience, salary (only if saved), resume file location, cover letter (if saved), plus saved
   answers whose keys match the boards' common questions (synonym table in `src/assist/questions.ts`).
   - Portal API (`src/portal/api.ts`): `GET /api/applications/:id/assist` (fields + board + job link),
     `POST /api/applications/:id/assist/answer` (save an answer to the profile via the existing R39 answers editor
     path, role-aware), `POST /api/applications/:id/assist/draft` (one AI draft for a typed question via `src/draft`,
     returned pending; saved only on explicit approve — same approval rules as R46), `POST .../assist/applied`.
     Only for entries whose `ats` is a board. CSRF/session rules unchanged.
   - Portal UI: new `src/portal/public/assist.js` view at `#/assist/<id>` and an "Assisted apply" button on board
     entries' detail: rows with **Copy** buttons (`navigator.clipboard.writeText`), the cover letter textarea, an "Add a
     question" form (save / draft with AI → approve), "Open job page" (plain `<a target="_blank" rel="noopener
     noreferrer">`), and **I applied**. The Apply page shows the panel when the run comes back with step `assisted`.

5. **Email rules** (`src/monitor/`)
   - `classify.ts`: board rules table keyed by board, used only when the sender is in that board's domains:
     Indeed ("application submitted", "Indeed Application:"), LinkedIn ("your application was sent to", "your
     application was viewed by"), ZipRecruiter ("you applied to", "application was viewed"), Glassdoor, Dice,
     Wellfound equivalents; plus interview/rejection forwarding phrases they use. New class `viewed`: adds an event,
     never changes status (`Tracker.applyMail` records it as a `viewed` event at the current status).
   - `match.ts`: `ATS_SENDER_DOMAINS` gets the board domains so entries with `ats: <board>` score; boards' job hosts
     join `ATS_JOB_HOSTS` (a board URL says nothing about the employer's domain). Board domains are shared, so a
     match is never `verified`: rejection/offer still go to the inbox for the candidate (existing safety rule) —
     confirmations, viewed and interview apply automatically when the subject names the company/title.
   - `sync.ts`: board sender domains are searched when the tracker has board entries in `SENT` statuses.

## Never (enforced by tests)

- `src/assist/**` and `src/boards/**` import nothing from `playwright`, `src/browser/**` or `src/engine/**` (static test).
- No cookies/credentials: fetches use `credentials: 'omit'` and the existing public-only client; nothing is written
  about the board but job data.

## Tests (all tagged `[R52]`, 100% per-file coverage kept)

- Unit: `boardOf` per board/host; resolver with sanitized synthetic fixtures under `test/fixtures/boards/` (Indeed
  in-board, Indeed company-site → Greenhouse, LinkedIn Easy Apply, LinkedIn external, ZipRecruiter/Glassdoor/Dice/
  Wellfound in-board, login wall, challenge); `assistedModeFor`; `openInBrowser` argument building per platform and
  URL refusal; run command (TTY yes/no, `--assisted`, `--json`); field map (all present, missing salary/cover letter
  omitted, role overlay, sponsorship wording); tracker `startAssisted` idempotency + `mark applied`; classify board
  rules per board with sanitized fixture emails (confirmation, viewed, interview, rejection, plus non-board sender
  ignored); match scoring for board entries.
- Integration: portal panel in Chromium — loopback fixture "board" server records every request; the panel loads,
  copy buttons put the right text on the clipboard (granted permission), save answer and AI draft (fake LLM) with
  approve, "I applied" moves the tracker to `submitted`; assert the board server saw no POST and no request other than
  the opener's single GET, and no Playwright page was attached to it. Mail monitor integration: fake provider with
  board emails updates a board entry (confirmed, viewed event, rejection to inbox). CLI integration:
  `apply <indeed url> --assisted --json` with stubbed resolver/opener creates the entry; `apply mark <id> applied`.

## Risks

- Real board markup drifts and Indeed often serves a challenge to plain fetches — handled by falling back to assisted
  mode rather than failing; fixtures are synthetic so live behaviour is checked in SRI-91 QA.
- Scope overlap with SRI-81: kept in `src/boards/` behind one function so SRI-81 can replace it.
- Board mail is from shared domains, so final moves (rejection/offer) need candidate confirmation; documented.
- Clipboard API needs a secure context: the portal is `http://127.0.0.1` (secure context per spec) — verified in the test.
