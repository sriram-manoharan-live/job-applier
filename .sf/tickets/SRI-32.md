# SRI-32 — Profile schema v1, loader, dummy detection, question-key normalizer

Depends on SRI-28 (merged). Reuses SRI-29's `writeFileAtomic` and `resolveHomeRoot` (merged on main).
Blocks SRI-33 (CLI `--profile`, dry-run) and SRI-36 (label matcher uses `normalizeQuestionKey`).
Scope refs: R2, R3, R11, R12, §Data and interfaces. zod is locked at 4.6.7 (`npm ci` first: the
worktree has no `node_modules`).

## Compatibility target: the real dummy profile

The M1 acceptance says loading `~/.job-applier/dummy/profile.json` must report dry-run. I inspected its
**shape only** (key names and value types, no values). The schema must accept it as it is:
- It has no `schemaVersion`, so the field is optional and defaults to `1`. If it is present it must be
  the literal `1`, and any other value fails with "unsupported schemaVersion".
- It has an unknown top-level key `_note`. The top level is a loose object: unknown keys are kept, not
  rejected.
- `workAuthorization` has extra booleans (`authorizedIndia`). It is `authorizedUS` and
  `requiresSponsorship` (required booleans) plus a catchall of `boolean | string`.
- `experience[].end` is `null` for the current job, so `end` is `string | null`, optional.
- The `answers` keys are camelCase (`howDidYouHear`, …), not normalized. The answers bank accepts any
  string key. Normalization is applied to keys written by `saveAnswer` and is used by the matcher
  (SRI-36) for lookups. It never rewrites existing keys.

The dummy profile is never copied into the repo. Tests build a synthetic profile in code.

## Files (`src/profile/`, replacing `.gitkeep`)

### `schema.ts`
- zod v4 schema `ProfileSchema` with `export type Profile = z.infer<…>`.
- Required: `person{firstName, lastName}`, `contact{email, phone}`, `workAuthorization{authorizedUS,
  requiresSponsorship}`, `voluntary{gender, race, hispanicLatino, veteran, disability}` (all strings).
- Optional: `preferredName`, `pronouns`, `phoneType`, `address` (with `line1`, `city`, `state`,
  `postalCode` and `country` required inside it, and `line2` optional), `links{linkedin?, github?,
  website?}`, `gpa`, `description`, `location`.
- Arrays: `experience[]{title, company, location?, start, end?: string|null, current?: boolean,
  description?}`, `education[]{school, degree?, field?, start?, end?, gpa?}` and `skills: string[]`. All
  three default to `[]`.
- `answers: record<string, string | boolean | string[]>`, default `{}`.
- `dummy?: boolean`, `resume?: string` (non-empty), `schemaVersion?: 1`.
- `contact.email` is a string with `z.email()`. Its error message is fixed text ("expected an email
  address"), so the value is never interpolated.
- `AnswerValueSchema` is exported for `saveAnswer`.

### `load.ts`
- `defaultProfilePath(env = process.env)` returns `path.join(resolveHomeRoot(env), 'profile.json')`, so
  it honours `JOB_APPLIER_HOME` the same way the home layout does.
- `class ProfileError extends Error { issues: { path: string; message: string }[] }`. The message is
  `Invalid profile <file>:\n  contact.email: expected string, received number`.
- `formatIssue(issue)` builds the message from **only** `issue.path`, `issue.code`, `expected` and the
  *type* of the received value. It never uses zod's own `issue.message`, so a future zod message that
  quotes input cannot leak. Paths are joined as `experience[0].title`, and the root is `(root)`.
  Covered codes: `invalid_type` (with missing → "required"), `invalid_format`, `invalid_value`,
  `invalid_union`, `too_small`, `unrecognized_keys`, and a generic fallback ("invalid value").
- `parseProfile(data: unknown, source: string): LoadedProfile` does pure validation. The test seam is
  a plain object, so no fs is needed.
- `loadProfile(file = defaultProfilePath())` → `readFile` → `JSON.parse`. A `SyntaxError` is
  **replaced**, not wrapped. V8's message quotes a snippet of the input, so it becomes `ProfileError`
  with "not valid JSON" only, and `cause` is not set. ENOENT gives "profile not found: <path>".
  Other read errors are rethrown.
- Returns `Profile & { resumePath: string }`. `resumePath` is `resume` resolved against the profile's
  directory, or `<dir>/resume.pdf` by default. Its existence is not checked here (the upload step
  checks it).
- The profile is frozen deeply (`Object.freeze` recursion), so a caller cannot flip `dummy` after load.

### `mode.ts`
- `isDryRun(profile: Pick<Profile, 'dummy'>): boolean` returns `profile.dummy === true`. It takes one
  argument, so no option or flag can override it. A test asserts `isDryRun.length === 1` and that
  extra arguments passed through a cast change nothing.
- SRI-33 owns combining this with CLI flags. Its rule ("a dummy profile is always dry-run") is
  documented in the JSDoc.

### `fingerprint.ts`
- `profileFingerprint(profile)` returns `sha256` of canonical JSON (keys sorted recursively, arrays in
  order) as a hex string, truncated to 16 chars and prefixed `p1:`.
- It excludes `answers` (and the derived `resumePath`). Answering pending questions (R12) must not
  invalidate the fingerprint stored in `state.json` before `apply resume`. The output is a hash only and
  contains no values.

### `normalize.ts`
- `normalizeQuestionKey(label)`:
  1. NFKD normalization, then combining marks `\p{M}` are stripped (é → e).
  2. Lowercase.
  3. Apostrophes (`'’`) and periods **between or after letters/digits** are dropped, so `U.S.` → `us`
     and `don't` → `dont`.
  4. Every other run of chars outside `[\p{L}\p{N}]` becomes a single space: `?`, `*`, `/`, `-`, `:`,
     and parentheses. This drops the required-field `*` and trailing punctuation.
  5. The result is trimmed.
- It is idempotent: `n(n(x)) === n(x)`.

### `answers.ts`
- `saveAnswer(profilePath, key, value)`:
  1. Validate `value` with `AnswerValueSchema` and reject an empty normalized key. Errors never echo
     the value.
  2. `realpath(profilePath)`. A symlinked profile updates its target rather than replacing the link
     (`writeFileAtomic` replaces links).
  3. Read the **raw** JSON and validate it with `parseProfile` (an invalid profile is refused, not
     overwritten).
  4. Set `raw.answers[normalizeQuestionKey(key)] = value` on the raw object. Unknown keys such as
     `_note`, the key order and the `answers` that existed before are preserved, and the parsed
     defaults are not written back.
  5. `writeFileAtomic(real, JSON.stringify(raw, null, 2) + '\n')`. The temp file plus rename leaves the
     mode at 0600.
- `index.ts` is a barrel re-exporting the public API. It is covered via an import in one test.

## Tests (`test/unit/profile/*.test.ts`, synthetic profile builder in `test/unit/profile/fixture.ts`)
- The builder `syntheticProfile(overrides)` uses `@example.com` / `example.org` (RFC 2606),
  `+1 555-0142`, and an address without a street type (e.g. `"Unit 7"`), so the PII scan stays green.
  The file sits outside `test/fixtures` but is tracked, so the scan applies.
- **AC1**: a valid synthetic profile written to a temp dir (0600) loads, and the defaults are applied.
  `dummy: true` → `isDryRun` is true, and absent/false → false. The arity test and the frozen-object
  test cover "no API parameter turns it off".
- **AC2**: `contact.email` deleted → the error names `contact.email` and "required". `contact.email: 42`
  → it names `contact.email` and "expected string". A bad email, a bad nested path
  `experience[0].start` and a wrong `schemaVersion` → the message does **not** contain the offending
  value (asserted with `not.toContain(String(value))` on a distinctive sentinel string). The test also
  checks that invalid JSON whose text contains a sentinel does not leak it. ENOENT gives a clear
  message, and a non-ENOENT read error (path is a directory → EISDIR) is rethrown.
- Each `formatIssue` branch is covered via `parseProfile`, and the fallback is covered with a
  synthetic issue.
- **AC3**: `normalizeQuestionKey('Are you legally authorized to work in the U.S.?') ===
  normalizeQuestionKey('are you legally authorized to work in the us')`. Further cases: a trailing `*`,
  curly apostrophes, accents, collapsed whitespace and tabs, idempotence, and an empty string.
- **AC4**: `saveAnswer` on a temp profile, then a reload returns the answer under the normalized key.
  The file stays 0600 (checked with `stat`), `_note` and other unknown keys are preserved, and
  overwriting an existing answer works. An invalid value is rejected without writing (the file bytes
  are unchanged). An invalid profile is refused. A symlinked profile path updates the target and keeps
  the link. Bool and string[] values are tested.
- Fingerprint: it is stable across key order, changes when a value changes, is unchanged when only
  `answers` changes, and its output does not contain any profile string.
- `defaultProfilePath` with an injected `JOB_APPLIER_HOME`.
- **AC5**: 100% per-file coverage. `npm run check` must pass (typecheck, lint, coverage).

## Risks
- **Leaking values through zod.** Mitigated by never using `issue.message` and by sentinel tests on
  every code path. `unrecognized_keys` lists key *names* (not values), which is acceptable. It only
  occurs if a strict object is added later.
- **JSON.parse messages quote input** (V8 ≥ 11). They are replaced entirely, and a test covers it.
- **Schema too strict for the real dummy profile.** I checked the shape against the dummy profile
  (types only). At implement time a one-off local check runs `loadProfile` on it and prints only
  `isDryRun`. That check is not committed and no values are printed.
- **Concurrent `saveAnswer`** (two writers) could lose an update. Acceptable because R19 forbids parallel
  live runs. A lock is out of scope.
- **Fingerprint excluding answers** is a design choice for R12 resume. SRI-39 (state store) may revisit
  it.
- `RunContext.profile` in `src/types.ts` stays `unknown`. Narrowing it is left to the consumers
  (SRI-33/SRI-39), to keep this change scoped.
