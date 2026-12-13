# SRI-72 — Portal board UI: applications by status, detail timeline, screenshots and actions

Adds R38 on top of merged SRI-71 (`startPortal`, allowlisted static assets, strict CSP `script-src 'self'`,
`/api/session` → `{ csrf, mode, dryRun }`, `GET /api/applications`, `GET /api/applications/:id` → `{ application
(with events), progress (pendingQuestions, lastResult, finished…) | null, screenshots: [{ n, step }] }`,
`POST …/status`, `POST …/resume`, `GET …/screenshots/:n`) and SRI-68 (`STATUSES`, `TRANSITIONS`, event sources
`cli|portal|mail|import`). Answering pending questions and live resume status are SRI-73: here pending
questions are shown read-only and resume reports the server's reply (202 started / 409 reason).

## Decisions (made without asking)

- **"Plain TypeScript, no build step"**: the page's code is written as `.ts` with erasable syntax only
  (tsconfig already has `erasableSyntaxOnly`). The portal serves it as JavaScript by stripping types at read
  time with `node:module`'s `stripTypeScriptTypes` (Node ≥ 23.2; engines is ≥ 23.6). No
  bundler, no output directory, no framework. The browser imports `/view.ts` and `/app.ts` served as
  `text/javascript`. Stripping is mode `'strip'` (no transform), so any non-erasable syntax fails loudly in the
  unit test that reads every asset.
- **Split for coverage**:
  - `src/portal/public/view.ts` — pure view-model functions, no DOM: `groupByStatus`, `filterApplications`
    (status set, ATS, case-insensitive text over company/title/ATS), `statusCounts`, `badgesFor` (needs input,
    blocked), `allowedMoves(status, transitions)` (excludes `withdrawn`, which has its own action),
    `canWithdraw`, `timelineItems` (newest first, source label CLI/Portal/Mail/Import, status, note),
    `screenshotItems(appId, shots)` (URL + alt text), `pendingItems`, `safeJobUrl` (http/https only, else
    null), `formatWhen`, `parseRoute`/`routeHref` (hash routes `#/`, `#/table`, `#/applications/<64-hex>`),
    `nextFocus(grid, position, key)` for arrow-key navigation. Imported by Node unit tests → 100% per file
    under the existing coverage gate (the `src/portal/public/**` exclusion narrows to `app.ts` only).
  - `src/portal/public/app.ts` — DOM glue only (fetch, render with `createElement`/`textContent`, events).
    Browser-only, so it stays excluded from v8 Node coverage and is covered by the Playwright tests, which
    also assert via Chromium's `page.coverage` (JS coverage) that every function in `app.ts` ran. Never
    `innerHTML`; all values from the API (company, titles, notes, question labels) go through `textContent`.
- **Lifecycle source of truth**: the browser can't import `src/tracker`, so `/api/session` additionally returns
  `{ statuses: STATUSES, transitions: TRANSITIONS }`; the view takes them as arguments. Column order =
  `STATUSES` order.
- **Board**: one `<section role="region" aria-labelledby>` column per status (empty columns shown, count in the
  heading), card = link `<a href="#/applications/<id>">` with company, title, ATS, last update, badge. Columns
  are `role="list"`/cards `role="listitem"`. Arrow keys move between cards (left/right across columns,
  up/down within); Enter opens. Filters: status (multi-select checkboxes), ATS `<select>` built from the data,
  text `<input type="search">`; counts per status reflect the filters; a summary line in an `aria-live` region.
  View toggle Board/Table (`aria-pressed` buttons; the table is a real `<table>` with `<th scope>`, newest first,
  with company, title, ATS, status and updated date only — kept minimal).
- **Detail** (`#/applications/<id>`): heading, status, job link (`target=_blank rel="noopener noreferrer"`,
  only if `safeJobUrl`), timeline `<ol>`, screenshot gallery (`<figure>` + `<img src="/api/applications/<id>/
  screenshots/<n>" alt="Step n: step">` + `<figcaption>`, click/Enter enlarges in a `<dialog>`), pending
  questions (label, required, type/options; read-only), actions:
  - Mark status: `<select>` of `allowedMoves` + optional note + button → `POST …/status` with CSRF header;
    re-fetch detail and board; errors shown in a `role="alert"` region.
  - Resume: enabled when progress exists and not finished → `POST …/resume`; 202 → "Resume started", 409 →
    server message.
  - Open job page: the link above.
  - Withdraw: two-step in-page confirm (no `window.confirm`), → `status: 'withdrawn'`; hidden when not allowed.
  Back link returns to the board keeping filters (filters live in module state; the hash holds only the route).
- **Static allowlist**: `ASSETS` gains `/app.ts`, `/view.ts` (type `text/javascript`, `strip: true`); `/app.js`
  is removed (index.html loads `/app.ts`). Still a fixed map; no URL reaches the filesystem.
- **Typecheck**: `src/portal/public/tsconfig.json` (extends root, `lib: ["ES2024", "DOM"]`, `types: []`) for the
  browser files; the root tsconfig excludes `src/portal/public/app.ts` and `npm run typecheck` runs both
  (`tsc --noEmit && tsc --noEmit -p src/portal/public`). `view.ts` uses no DOM types so it type-checks in both.
  ESLint: browser globals for `src/portal/public/*.ts`; projectService finds the nested tsconfig.

## Files

- `src/portal/public/view.ts` (new), `src/portal/public/app.ts` (new, replaces `app.js`),
  `src/portal/public/index.html`, `src/portal/public/app.css`, `src/portal/public/tsconfig.json` (new).
- `src/portal/static.ts` — `.ts` assets via `stripTypeScriptTypes` (no cache: two small local files).
- `src/portal/server.ts` — `/api/session` adds `statuses` and `transitions`.
- `tsconfig.json`, `package.json` (typecheck script), `eslint.config.js`, `vitest.config.ts` (exclude only
  `src/portal/public/app.ts`, comment updated).

## Tests

- `test/unit/portal/view.test.ts` — every view function at 100%: grouping into all status columns (empty ones
  kept, order), filtering by each criterion and combinations, counts, badges, allowed moves per status (final
  statuses → none; withdraw separate), timeline order and source labels, screenshot URLs/alt text, `safeJobUrl`
  (`javascript:`, `data:`, relative, null), route parse/format incl. bad ids, `nextFocus` edges (empty
  columns skipped, clamp).
- `test/unit/portal/static.test.ts` — `.ts` assets served stripped (no type annotations, parses as a module
  via `new vm.SourceTextModule`/`node --check`-style check), `/app.js` no longer served, no external origins,
  no inline handlers, no `innerHTML`.
- `test/unit/portal/server.test.ts` — `/api/session` includes statuses and transitions.
- `test/integration/portal-board.test.ts` (Playwright via `useFixtureBrowser().newPage()` against a real
  `startPortal` on a temp home seeded with several applications across statuses/ATSes, events from every
  source, two screenshots, pending questions; no real ATS, no submissions):
  - opening the launch URL lands on the board; every status column renders with the right counts and each
    card in its status column; a hostile company name (`<img src=x onerror=…>`) renders as text.
  - filters by status, ATS and text change cards and counts; table toggle shows the same rows.
  - keyboard: Tab to first card, arrow keys move focus, Enter opens detail; ARIA roles present.
  - a card opens its detail: timeline entries (CLI, portal, mail, import labels), pending questions, job link
    attributes, gallery image loads (`naturalWidth > 0` with a real 1×1 PNG) and enlarges.
  - marking a status in the detail persists to tracker.json with `source: 'portal'` and, back on the board,
    the card is in the new column; withdraw needs the confirm step; invalid move not offered.
  - resume uses an injected fake `JobRunner` (no child process, no browser run) → "Resume started"; busy → 409
    message shown.
  - JS coverage via `page.coverage` asserts every function in `app.ts` executed.

## Risks

- **`stripTypeScriptTypes` is experimental** in Node 23/24 and prints an ExperimentalWarning; the CLI already
  runs with `--disable-warning=ExperimentalWarning`. If unavailable it throws at first asset read → covered by
  a static test, and startup reads assets eagerly so a failure is visible immediately.
- **DOM lib vs Node types**: kept apart by the nested tsconfig so `fetch`/`Response` types don't clash.
- **CSP**: no inline scripts/styles/handlers; the gallery uses same-origin image URLs (`img-src 'self'`),
  cookies flow because the page and API share the origin.
- **Coverage claim for `app.ts`**: v8 Node coverage can't see browser code; the Playwright function-coverage
  assertion is the honest substitute and is documented in `vitest.config.ts`.
- **Answering questions** in the portal is out of scope (SRI-73); the resume button surfaces the 409 instead.
