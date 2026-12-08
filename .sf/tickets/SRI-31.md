# SRI-31 — Gitignore, PII-scan test, gitleaks pre-commit and CI

Depends on SRI-28 (merged: Node 23.6 native TS, Vitest 4 `unit`/`integration` projects, 100% per-file
coverage over `src/**`, CI runs `npm run check`). Blocks SRI-35, SRI-41, SRI-42. Scope refs: R27, R30,
[30] gitleaks, [41] RFC 2606, [42] NANP 555-01xx.

## Approach

### `src/hygiene/pii.ts` (the reusable scanner; `apply capture` reuses it in R30)
Pure functions, no I/O except the explicit file helpers, so it reaches 100% coverage easily.

- `type PiiPattern = 'email' | 'phone' | 'ssn' | 'street-address' | 'profile-value'`.
- `type PiiHit = { file: string; line: number; pattern: PiiPattern }`. **No matched text, ever.** There is
  no field for it, so a caller cannot print it by accident.
- `scanText(text, { file, extraValues?, allow? }): PiiHit[]` — line by line:
  - **email**: `[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+\.)+[A-Za-z]{2,}`; allowed when the domain is (or ends
    with `.`) `example.com`, `example.net`, `example.org`, or the TLD is `test`, `example`, `invalid`,
    `localhost`. Case-insensitive.
  - **phone**: NANP shapes — optional `+1`/`1`, area code with or without parens, separators `-`, `.`,
    space: `(?<!\d)(?:\+?1[\s.-]?)?\(?([2-9]\d{2})\)?[\s.-]?(\d{3})[\s.-]?(\d{4})(?!\d)`, plus a bare
    `\b\d{3}-\d{4}\b` (7-digit, e.g. `555-0142`). Allowed when exchange is `555` and line number is
    `0100`–`0199`. Requiring separators/parens or exactly 10 digits limits false positives on hex,
    timestamps, version numbers; the plain 10-digit form is included only with a separator present
    somewhere to avoid matching long numeric IDs (tuned against the repo in implement).
  - **ssn**: `(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)`, excluding invalid-area `000`/`666`/`9xx` is *not* done —
    any SSN-shaped string is flagged (fixtures have no reason to contain one).
  - **street-address**: number + 1–4 capitalised words + suffix (`Street|St|Avenue|Ave|Road|Rd|
    Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Place|Pl|Way|Terrace|Parkway|Pkwy`) as a word.
  - **profile-value**: each string in `extraValues` (case-insensitive substring); values shorter than 4
    chars are skipped to avoid noise.
- `loadAllowlist(text): Allowlist` — parses `.pii-allowlist` lines: `<path-glob>:<pattern>` or
  `<path-glob>:<line>:<pattern>`, `#` comments. Matching by path + pattern (+ line). Kept tiny and
  explicit; no value-based entries (they would put PII in the repo).
- `profileValues(json: unknown): string[]` — collects the identifying fields of the parsed dummy
  profile (first/preferred name, email, phone, address lines, links). Changed during implementation:
  every string leaf flagged hundreds of lines of ordinary prose, and the dummy surname is an ordinary
  word in this repo. Values with no letter (postal codes) are skipped too.
- `isProbablyText(buf)` — no NUL byte in the first 8 KiB; binary files are skipped.
- `scanFiles(paths, { root, readFile?, extraValues?, allow? }): Promise<PiiHit[]>` — reads each, skips
  binaries and missing files (a deleted-but-tracked file in a dirty worktree), aggregates hits.
- `formatHits(hits): string` — `file:line  pattern` lines only.
- `loadDummyProfileValues(home = resolveHomeRoot()): Promise<string[]>` — reads
  `<home>/dummy/profile.json` if present, returns `[]` on ENOENT; never logs. (Reuses
  `resolveHomeRoot` from `src/home/layout.ts`.)

### `src/hygiene/scan-cli.ts` (+ `scripts`)
`runPiiScan(argv, { out, err, cwd, git? })` — modes: `--tracked` (paths from `git ls-files -z`),
`--staged` (`git diff --cached --name-only -z --diff-filter=ACMR`, content read from the index with
`git show :<path>` so what is checked is what gets committed), or explicit paths. Exit 1 with
`formatHits` on any hit. `git` runner injectable so it is unit-tested to 100%. A tiny
`bin/pii-scan.ts` shim calls it (like `bin/apply.ts`); `npm run pii-scan`.

### `test/unit/pii-scan.test.ts` (the R27 gate; ticket says `test/pii-scan.test.ts` — placed under
`test/unit/` so the existing `unit` project picks it up, no vitest config change)
- Scans `test/fixtures/**` (walked with `readdir` recursive, so untracked fixtures are caught too) and
  every `git ls-files` path, with the dummy profile values when present, and `.pii-allowlist`.
- Asserts `hits` is empty; failure message is `formatHits(hits)` (file:line + pattern, no value).

### Unit tests `test/unit/hygiene/pii.test.ts`, `scan-cli.test.ts`
All PII-like inputs are built at runtime (`'jane' + '@' + 'gmail.com'`, `['212','555','1234'].join`)
so the repo-wide scan does not flag the tests. Cases cover every AC:
- planting a gmail address / a non-555-01xx phone number in a temp fixture → hit with file + line, and the
  formatted output does **not** contain the value;
- `someone@example.com`, `555-0142`, `.test`/`.invalid`/`.localhost` emails pass;
- SSN, street address, profile value hits; allowlist suppression; binary skip; missing-file skip;
  profile loader ENOENT → `[]`, other errors rethrow; CLI modes and exit codes.

### Integration test `test/integration/pre-commit.test.ts`
Creates a temp git repo, copies the hook, sets `core.hooksPath`, stages a file with a runtime-built
non-RFC-2606 email, runs `git commit` → non-zero and stderr names the file but not the address;
staging an `example.com` email → commit succeeds.

### Hook, gitleaks, gitignore, CI
- `.githooks/pre-commit` (POSIX sh): runs `node <repo>/bin/pii-scan.ts --staged`; then
  `gitleaks git --pre-commit --staged --redact --config .gitleaks.toml` **if `gitleaks` is on PATH**
  (warns otherwise). The PII guarantee in the AC comes from our scanner, so the hook works on machines
  without gitleaks. `npm run hooks:install` → `git config core.hooksPath .githooks`.
- `.gitleaks.toml`: `[extend] useDefault = true` plus custom rules `pii-email` (regex + allowlist of
  RFC 2606 domains via `[rules.allowlist] regexes`), `pii-phone-nanp` (with 555-01xx allowlist),
  `pii-ssn`; global allowlist for `package-lock.json`, `.sf/`.
- CI: new `gitleaks` job using `gitleaks/gitleaks-action@v2`? — it needs a licence for orgs; use the
  binary instead: download pinned release tarball, verify sha256, run
  `gitleaks git --redact --config .gitleaks.toml -v` with `fetch-depth: 0`. The PII scan itself runs
  in `npm run check` via vitest.
- `.gitignore` additions: `profile*.json` (except under `test/`), `resumes/`, `*.pdf`, `*.docx`,
  `screenshots/`, `*.png`/`*.jpg` outside fixtures (use `!test/fixtures/**`), `*.log`, `logs/`,
  `trace*.zip`, `traces/`, `*.har`, `.env*` (keep `!.env.example`), `browser/`, `user-data-dir/`,
  `.job-applier/`, `captures/`, `debug/`.

## Files
New: `src/hygiene/pii.ts`, `src/hygiene/scan-cli.ts`, `bin/pii-scan.ts`, `.githooks/pre-commit`,
`.gitleaks.toml`, `.pii-allowlist`, `test/unit/pii-scan.test.ts`, `test/unit/hygiene/pii.test.ts`,
`test/unit/hygiene/scan-cli.test.ts`, `test/integration/pre-commit.test.ts`.
Changed: `.gitignore`, `package.json` (`hooks:install`, `pii-scan`), `.github/workflows/ci.yml`,
`CONTRIBUTING.md` (one paragraph: run `npm run hooks:install`).

## Risks
- **False positives on the repo itself** (`.sf/scope.md` cites `555-0100–0199`, SHA hashes, lockfile
  integrity strings, version numbers). Mitigation: tight phone regex, skip `package-lock.json` via the
  allowlist, run the scan over the repo early in implement and tune; allowlist entries stay few.
- **Printing PII by accident**: hits carry no text field; tests assert the value is absent from output.
- **gitleaks not installed locally**: hook degrades to our scanner; CI installs a pinned, checksummed
  binary. gitleaks default rules may flag something in history — run with `--redact`, tune config.
- Line endings / huge files: skip binaries; report text files > 2 MiB as `too-large-to-scan` (allowlistable) instead of passing them silently.
