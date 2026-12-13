# SRI-74 — LinkedIn data-export importer for profile seeding and applied-jobs history

Adds R42 (scope addendum), keeping R5 (LinkedIn links still go through the public-page resolver), R24 (no values
in logs), R25 (0600 files / 0700 dirs). Builds on merged SRI-32 (`ProfileSchema`, `loadProfile`,
`normalizeQuestionKey`), SRI-68 (`Tracker`, `STATUSES` incl. `applied-elsewhere`, `sourceSchema` incl. `import`,
lifecycle where `applied-elsewhere` is a start state only) and SRI-73 (`writeProfile` with `.bak`, portal profile
editor, `api.js`, static `ASSETS` allowlist). No LinkedIn login, no network, no scraping: only the candidate's
own export file.

## Decisions (made without asking)

- **No new dependency for ZIP** — `src/importer/zip.ts`: a small reader over the central directory (method 0
  stored and 8 deflate via `zlib.inflateRawSync`), only `*.csv` entries, per-entry and total uncompressed caps
  (e.g. 20 MiB / 100 MiB, zip-bomb guard), ZIP64/encrypted entries refused with a clear error. Read in memory,
  nothing is extracted, so entry names cannot escape anywhere. A directory input reads `*.csv` one level deep
  plus one subfolder level (LinkedIn puts `Jobs/Job Applications.csv` in a subfolder).
- **CSV** — `src/importer/csv.ts`: RFC 4180 (quotes, `""`, CRLF, newlines inside quotes), strips a BOM, skips
  LinkedIn's `Notes:` preamble by finding the first row that contains a known header. Rows → records keyed by a
  normalized header (`lowercase`, non-alphanumerics dropped), so `Company Name` / `company_name` / `Company` all
  resolve through a per-file alias list.
- **Files recognized** (`src/importer/linkedin.ts`, by normalized basename, numeric suffix `_1` allowed, any
  folder): `Profile`, `Positions`, `Education`, `Skills`, `Email Addresses`, `PhoneNumbers`/`Phone Numbers`,
  `Job Applications`, `Saved Jobs`. Every file is optional; unknown files are ignored and listed by name only.
  Output: `LinkedInExport { profile?, positions[], education[], skills[], emails[], phones[], applications[],
  savedJobs[], files: { found[], missing[] } }`. Dates (`Jan 2020`, `2020`, `03/15/21`, `3/15/21, 10:05 AM`,
  `2021-03-15`) normalized to the profile's convention (`YYYY-MM` for experience/education, ISO for application
  dates); an unparseable date is kept as the raw string for profile fields and falls back to "now" only with a
  note for applications. Primary/confirmed email and the first mobile phone preferred.
- **Profile diff** — `src/importer/diff.ts` `proposeProfileDiff(current, export) → Change[]`, pure. Each change
  `{ id, section, op: 'add'|'change', path, before?, after, label }`, `id` = stable hash of section+path+after.
  - experience: matched by normalized company+title (+start when several); unmatched → `add`, matched with a
    different location/start/end/description → `change` of that field only. `current: true` when no end date.
  - education: matched by school (+degree); same add/change logic.
  - skills: case-insensitive set difference → one `add` per skill.
  - links: Profile.csv `Websites` (`[PERSONAL:https://…]`, `[COMPANY:…]`, `[OTHER:…]`, plain URLs) → `website`
    or `github` (by host) when absent or different; only `http(s)` URLs kept.
  - person/contact/location: first/last name, primary email, phone, `Geo Location` → `location`, `Summary` →
    `description`, offered only when different (all off by default in the UI; contact changes are flagged).
  - `applyChanges(current, accepted) → profile` applies only accepted ids; a change whose `before` no longer
    matches the live profile is skipped as `stale` (profile edited since the proposal) and reported.
  - Result goes through `writeProfile` (schema check, `.bak`, 0600) — the same path as the portal editor.
- **Proposal storage** — `src/importer/store.ts`: `~/.job-applier/imports/` (0700, created on demand, symlink
  refused like `ensureHome`). `apply import linkedin` writes `imports/linkedin-proposal.json` (0600, atomic):
  `{ createdAt, source: 'linkedin', changes, applications: summary counts }` — the parsed proposal, never the
  raw export. `--copy` additionally copies the given zip / CSVs into `imports/linkedin-<timestamp>/` (0600 files)
  so the original can be deleted; by default the export is read in place. `apply import prune` removes everything
  under `imports/` (proposal + copies) and says how many items it removed. A proposal is replaced by the next
  import and removed once fully decided (accepted or rejected).
- **Applied-jobs history** — new `Tracker.importApplied(items, { source: 'import' })` in `src/tracker/store.ts`,
  one locked read-modify-write: for each export application, skip if an existing entry matches by normalized
  company (`normalizeCompany`: lowercase, accents/punctuation and `inc|llc|ltd|corp|gmbh` suffixes dropped) +
  normalized title, or by the same `jobUrl`; otherwise add `{ appId: sha256(['import','linkedin',company,title,
  date]), ats: 'linkedin', company, title, jobUrl (LinkedIn job URL without query, kept as-is so the R5 public-page
  resolver handles it if the candidate applies to it), status: 'applied-elsewhere', createdAt: applied date,
  events: [{ type: 'imported', source: 'import', status: 'applied-elsewhere', ref: 'linkedin' }] }`. Duplicates
  inside the export collapse too. Re-importing is idempotent. Returns `{ added, duplicates }`.
  - `ats` for imported entries: the tracker's `ats` becomes `atsName.or(z.literal('linkedin'))` **in the tracker
    schema only** (`state` keeps the four ATS). Callers that index ATS tables by it (`monitor/match.ts`
    `ATS_SENDER_DOMAINS[...] ?? []`, the board's ATS filter) already tolerate an unknown key; checked with tests.
  - Saved Jobs are **not** applications: they are parsed (variant tests) and counted in the summary only.
  - Applications are added at import time (they are history, not profile data, and dedup makes it safe); the
    profile diff is the only thing that waits for acceptance. `--no-applications` skips them.
- **CLI** — `src/cli/commands/import.ts`, registered as `import` in `commandRegistry`/`COMMANDS`/`USAGE`;
  `validImportArgs`: `linkedin <path>` or `prune`.
  - `apply import linkedin <export.zip|dir>`: parse, add applications, store the proposal, print the diff as a
    numbered list (`+ experience: Title at Company (2020-01 – now)`, `~ experience[1].end: 2021-06 → 2022-01`)
    with files found/missing, then ask per change via `src/cli/prompt.ts` (`y/n/a(ll)/q`) when interactive.
    `--accept all|<id,id>` and `--json` (no prompt; JSON carries `changes`, `imported`, `files`) for scripting and
    the portal. Non-TTY without `--accept` → proposal saved, nothing applied, message points to the portal.
  - Logs: counts and file names only, never values (R24).
- **Portal** — `src/portal/api.ts`: `GET /api/import/linkedin` → `{ proposal | null }`;
  `POST /api/import/linkedin/accept { ids }` → applies via `applyChanges` + `saveProfile` inside `serial`, returns
  `{ applied, stale, profile }`, removes decided changes; `POST /api/import/linkedin/dismiss { ids }`. New DOM
  module `src/portal/public/import.js` (added to `ASSETS`, excluded from coverage like the other DOM modules)
  renders "Proposed from your LinkedIn export" at the top of the `#profile` section: one checkbox row per change
  (before → after), Accept selected / Dismiss; after accept the profile form reloads. Built with `textContent`,
  CSP-clean. Imported applications show up on the existing board under "Applied elsewhere" (no board change
  beyond the `linkedin` ATS value in the filter).
- **Privacy** — the export never enters the repo: `.gitignore` gains `Basic_LinkedInDataExport*`,
  `Complete_LinkedInDataExport*` and `*.zip`; the README tells the candidate to keep the export outside the repo;
  the pre-commit PII scan guards the synthetic fixtures. No path check against the work tree (not worth the
  complexity).

## Files

- New: `src/importer/{zip,csv,linkedin,diff,store,index}.ts`, `src/cli/commands/import.ts`,
  `src/portal/public/import.js`.
- Changed: `src/tracker/{schema,store,index}.ts` (`ats` incl. `linkedin`, `importApplied`, `normalizeCompany`),
  `src/cli/commands/index.ts`, `src/cli/main.ts` (command, usage, arg validation, `--accept`, `--copy`,
  `--no-applications`, result fields), `src/cli/commands/types.ts` (outcome `import`), `src/portal/api.ts`,
  `src/portal/static.ts`, `src/portal/public/{index.html,profile.js,app.css}`, `vitest.config.ts` (exclude
  `import.js` with the other DOM modules), `.gitignore`, `README.md` (how to request the export, what is read).

## Tests (100% per file)

- Fixtures `test/fixtures/linkedin/` — synthetic, fictional (names like "Avery Example", `@example.test`,
  `555-01xx` phones, companies "Globex Example Corp"): `full/` (all files), `variants/` (alternate headers:
  `Company`/`Company Name`, `Started On`/`Start Date`, BOM, CRLF, Notes preamble, quoted newlines, `_1` suffix,
  `Jobs/` subfolder), `minimal/` (Positions only). Zips are built in the tests from these dirs with a tiny
  test-side zip writer (stored + deflate), so no binary fixture is committed. `npm run pii-scan` must pass.
- `test/unit/importer/csv.test.ts` — quoting, escaped quotes, CRLF, multiline, BOM, preamble skip, empty file,
  ragged rows.
- `test/unit/importer/zip.test.ts` — stored + deflate, non-CSV skipped, caps exceeded, encrypted/ZIP64/garbage
  refused, truncated archive.
- `test/unit/importer/linkedin.test.ts` — each file and its header variants; missing files tolerated and reported;
  date formats; website parsing; primary email / mobile phone choice; dir vs zip give the same result.
- `test/unit/importer/diff.test.ts` — adds, field changes, no-op when equal, skills case-insensitive, links by
  host, stable ids, `applyChanges` applies only accepted ids, stale detection, result passes `ProfileSchema`
  (AC1).
- `test/unit/importer/store.test.ts` — 0700 dir / 0600 files, symlinked imports dir refused, `--copy`, prune.
- `test/unit/tracker/store.test.ts` (extend) — `importApplied`: status `applied-elsewhere`, source `import`,
  dedup against existing (company suffix/case/accents, title), against jobUrl, within the export, idempotent
  re-import, `linkedin` ats round-trips the schema, lifecycle moves out of `applied-elsewhere` still work (AC2).
- `test/unit/cli/import.test.ts` + `main.test.ts` — arg validation/usage, interactive accept per change (fake
  prompt), `--accept all`, `--accept <ids>`, `--json`, non-TTY saves proposal only, `prune`, no values in logs.
- `test/unit/portal/api.test.ts` (extend) — GET proposal (null / present), accept writes the profile with `.bak`
  0600 and only the chosen ids, stale reported, dismiss, 400 on bad body; `static.test.ts` serves `import.js`.
- `test/integration/linkedin-import.test.ts` (Playwright, shared Chromium) — run `apply import linkedin` via
  `main()` on a zip built from `full/` into a temp home with a dummy profile; start the portal; the `#profile`
  section lists the proposed diff; accept two changes → profile file has exactly those, `.bak` exists; the board
  shows the imported applications under "Applied elsewhere" once each, and a second import adds none (AC1, AC2).
- `npm run check` (typecheck, lint, coverage 100% per file) and `npm run pii-scan` (AC3).

## Risks

- **Export format drift** — LinkedIn renames columns and files over time; aliases + normalized headers absorb
  most of it, unknown files are listed, never fatal. Real exports are never used in tests.
- **Widening tracker `ats`** — touches a strict schema shared with the board and mail monitor; kept to the
  tracker schema and covered by tests on both consumers.
- **Dedup false positives/negatives** — company+title is a heuristic (ticket's rule); a CLI-created entry with
  `title: null` only matches by `jobUrl`, so it may coexist with an imported one — acceptable, documented.
- **Hand-rolled ZIP reader** — scoped to what LinkedIn produces (stored/deflate, no ZIP64, no encryption) with
  size caps; anything else is refused with a message asking to unzip and pass the folder.
- **PII** — proposal file holds profile values, so it lives only in the 0700 home dir, 0600, and is prunable; no
  handler or CLI log prints values.
