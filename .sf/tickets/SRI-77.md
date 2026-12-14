# SRI-77 — Resume PDF import: extract text and propose profile updates for approval

Adds R45 (scope addendum), feeding R13 (Workday resume-parse reconciliation compares against the accepted profile;
no R13 code here). Builds on merged SRI-73 (`writeProfile` with `.bak`, portal profile editor, `api.js`, static
`ASSETS`), SRI-74 (`src/importer/`: `Change`/`changeSchema`, `applyChanges` with stale detection, proposal store in
`~/.job-applier/imports/` 0700/0600, `apply import …` CLI with `--accept`/`--json`/per-change prompt, portal
`import.js` panel and `/api/import/linkedin*` routes) and SRI-101 (role profiles: accept goes to the role the
editor shows, over the shared base). The resume only leaves the machine on an explicit command, to the configured
model provider; it is never logged.

## Decisions (made without asking)

- **PDF text: `unpdf`, pinned exact** (maintained, wraps pdf.js's serverless build, no native deps, works on Node ≥ 23).
  `src/resume/pdf.ts` `extractPdfText(bytes) → { text, pages }`: checks `%PDF-` magic, size cap 10 MiB, page cap
  100; `mergePages` text. Encrypted, damaged or image-only (no text layer) PDFs fail with fixed messages that never
  quote the file (pdf.js error text is dropped, it can echo content). The text lives only in memory; nothing is
  written to `imports/` except the parsed proposal (allowed by the ticket, not needed).
- **Extraction schema** — `src/resume/schema.ts`, zod (v4, already a dep), one schema for both providers (JSON Schema
  via `z.toJSONSchema`, structured-output-safe: every object `additionalProperties: false`, all keys required,
  optional values as `null`). Mirrors profile v1's resume-derivable parts only: `person {firstName,lastName}`,
  `contact {email, phone}`, `location`, `summary`, `links {linkedin, github, website}`, `experience[] {title,
  company, location, start, end, current, description}`, `education[] {school, degree, field, start, end, gpa}`,
  `skills[]`. **Every value is `{ value, source_quote }`** (dates as `YYYY-MM`, the profile's convention, with the
  quote holding the resume's own wording). No `voluntary`, `workAuthorization`, address or answers fields exist in
  the schema at all.
- **Quote verification** — `src/resume/verify.ts` `verifyExtraction(extraction, text) → { facts, dropped }`, pure.
  Normalization: NFKC, ligatures/soft hyphens/zero-width removed, all dashes → `-`, curly quotes → straight, all
  whitespace runs → one space, case-insensitive. A value survives only if its `source_quote` (non-empty, ≥ 2 chars)
  is a substring of the normalized text; for verbatim-style fields (names, title, company, school, degree, field,
  skills, email, links, location) the normalized value must also occur inside its quote (so a real quote cannot
  vouch for an invented value). Dates, phone and `current` need only the quote. A list item whose required field
  (`title`+`company`+`start`; `school`) fails is dropped whole; a failing optional field is just omitted. `dropped`
  counts by section only (no values), shown as "N value(s) without a verifiable source were dropped".
- **LLM provider** — `src/llm/`:
  - `provider.ts`: `interface LlmProvider { name; extractResume(input: { pdf: Buffer; text: string; jsonSchema;
    instructions }): Promise<unknown> }` + `LlmError` (typed `kind`: `auth | refused | rate-limit | unavailable |
    bad-output | truncated | failed`, fixed user-facing messages, no response or resume text inside).
  - `anthropic.ts` — `@anthropic-ai/sdk` pinned exact; client from the SDK credential chain (`new Anthropic()`:
    `ant auth login` profile or `ANTHROPIC_API_KEY`; the tool never reads, stores or prints keys). Request on the beta
    endpoint (fallbacks need it): `client.beta.messages.stream({ model, max_tokens: 32000, thinking: { type:
    'adaptive' }, output_config: { effort, format: { type: 'json_schema', schema } }, betas:
    ['server-side-fallback-2026-07-01'], fallbacks: 'default', messages: [{ role: 'user', content: [ { type:
    'document', source: { type: 'base64', media_type: 'application/pdf', data } }, { type: 'text', text:
    instructions } ] }] }).finalMessage()` — streaming so a long adaptive-thinking turn does not hit HTTP timeouts.
    Inline base64 only (no Files API upload, nothing persisted). `stop_reason` checked first: `refusal` →
    `LlmError('refused')` with `stop_details.category`, `max_tokens` → `truncated`, anything but `end_turn` →
    `failed`; then the text block is `JSON.parse`d and returned (validated by the caller). If the installed SDK's
    `beta.messages.parse`/`zodOutputFormat` works with zod v4 and the beta params, use it instead — checked at
    implementation, same tests. Errors mapped with the SDK's typed classes, most specific first:
    `AuthenticationError`/`PermissionDeniedError` → `auth` ("sign in with `ant auth login` or set
    `ANTHROPIC_API_KEY`, or set `llm.provider` to `claude-code`"), `RateLimitError`, `BadRequestError`,
    `APIConnectionError`/`InternalServerError` → `unavailable`, `APIError` → `failed`. The client is injectable
    (tests pass a fake object and real SDK error instances; no live calls).
  - `claude-code.ts` — headless Claude Code for users without an API key: `claude -p --output-format json
    --json-schema <schema> --tools "" --model <model> --no-session-persistence` (flags re-checked against `claude
    --help` at implementation: `--json-schema`, `--output-format`, `--tools`, `--model` confirmed on 2.1.346;
    session-persistence flag to confirm). The extracted **text** (not the PDF: no tools means it cannot read a file)
    goes on stdin with the instructions; nothing on argv but flags. Reads the JSON result's structured output field
    (`structured_output`, confirmed at implementation), `is_error`/non-zero exit → `LlmError`. Spawned with
    `execFile` (no shell), timeout 10 min, injectable runner; a missing binary → clear message. Tests use a fake
    `claude` script under `test/fixtures/claude/` (like `fake-orca`).
  - `index.ts` `createProvider(config)`.
- **Config** — `config.json` gains `llm: { provider: 'anthropic' | 'claude-code' (default anthropic), model (default
  `claude-opus-5-5`), effort: 'low'|'medium'|'high'|'xhigh'|'max' (default `high`: Opus 5.5 defaults to medium, set
  explicitly) }` in `src/config/config.ts`; `apply import resume --provider <p>` overrides for one run.
- **Diff** — reuse `src/importer/diff.ts`. Refactor `proposeProfileDiff` to take a source-neutral `ProfileFacts`
  (`{ person, email, phone, location, summary, links: {linkedin?, github?, website?}, positions, education, skills }`);
  `linkedin.ts` gets a small `factsFromExport()` adapter (LinkedIn tests unchanged, ids stable), `src/resume/facts.ts`
  maps verified extraction to it. `changeSchema` gains optional `quote` (the verified source quote(s) for the
  change), shown under the label in CLI and portal. Adds `links.linkedin` handling (LinkedIn import never sets it).
  **EEO guard**: `applyChanges` refuses (stale) any change whose path starts with `voluntary`,
  `workAuthorization`, `answers`, `dummy` or `resume` — defense in depth on top of the schema not having them.
- **Proposal store** — generalize `src/importer/store.ts` to one proposal per source:
  `imports/<source>-proposal.json`, `proposalSchema` gets `source: 'linkedin' | 'resume'` (read defaults missing
  `source` to `linkedin` so an existing file still loads) and `applications` optional (resume has none), plus
  `dropped` counts for resume. `readProposal/saveProposal/settleChanges/acceptChanges` take the source. The resume
  proposal holds values and quotes (resume snippets): 0600 in the 0700 dir, removed when fully decided, and by
  `apply import prune`. Nothing is written to the profile here.
- **Pipeline** — `src/resume/index.ts` `importResume({ home, profile, path, provider, now })`: read file (lstat,
  regular file, size cap) → `extractPdfText` → provider → zod-validate → `verifyExtraction` → `factsFromResume` →
  `proposeProfileDiff` → `saveProposal('resume')`. Returns `{ proposal, dropped }`. No logging of text, quotes or
  values anywhere; logger calls carry counts and section names only.
- **CLI** — `apply import resume [path]` (default `~/.job-applier/resume.pdf`, i.e. `home.root/resume.pdf`):
  `validImportArgs` accepts `resume` with 0–1 path; `--accept all|<ids>`, `--json`, interactive `y/n/a/q` per change
  reuse the LinkedIn flow (shared helpers); `--provider` only valid with `import resume`; `--copy`/
  `--no-applications` stay LinkedIn-only. Prints "Sending your resume to <provider> (<model>) to read it…" before
  the call (explicit-command privacy notice). Non-TTY without `--accept` → proposal saved, points to the portal.
  USAGE updated.
- **Portal** — routes generalized to `/api/import/:source` with `source ∈ {linkedin, resume}` (old LinkedIn URLs keep
  working since they match): `GET` proposal, `POST …/accept`, `POST …/dismiss`, plus `POST /api/import/resume`
  `{}` that runs `importResume` on the default path (no path from the browser: the portal never reads arbitrary
  files) with the provider from `ApiContext` (injectable `llm` factory; tests inject the fake). One import at a time
  (409 while running); errors return the fixed `LlmError`/PDF messages. `import.js` generalized: one panel per
  source ("Proposed from your resume" / "…LinkedIn export"), each change row shows its quote, all resume changes
  unticked for person/contact like LinkedIn; an "Import resume" button on the Profile page (disabled with a hint
  when no `resume.pdf`; GET reports `resumeAvailable`). After accept the profile form reloads. CSP-clean,
  `textContent` only.
- **Privacy tests** — capture logger sinks, stdout/stderr and the audit log during CLI and portal imports and assert
  no synthetic resume string or quote appears there (only in the proposal file and the explicit diff output).

## Files

- New: `src/resume/{pdf,schema,verify,facts,index}.ts`, `src/llm/{provider,anthropic,claude-code,index}.ts`,
  `test/support/pdf.ts` (tiny synthetic PDF writer: Helvetica text objects, computed xref; fictional data),
  `test/fixtures/claude/fake-claude` (fake headless CLI).
- Changed: `package.json`/lock (`@anthropic-ai/sdk`, `unpdf`, exact pins), `src/importer/{diff,store,index,
  linkedin}.ts`, `src/config/config.ts`, `src/cli/commands/import.ts`, `src/cli/main.ts` (usage, args,
  `--provider`), `src/portal/api.ts` (+ server wiring of the provider factory), `src/portal/public/{import.js,
  profile.js,app.css}`, `README.md` (resume import, providers, auth via `ant auth login` / `ANTHROPIC_API_KEY`, what
  is sent where).

## Tests (100% per file, names tagged `[R45]`, no live model calls)

- `test/unit/resume/pdf.test.ts` — synthetic PDFs built in-test (one page, multi-page, ligature/dash text): text
  extracted; not-a-PDF, oversize, too many pages, damaged, no text layer → fixed messages without content.
- `test/unit/resume/schema.test.ts` — valid extraction parses; missing `source_quote`, extra keys, wrong types
  rejected; JSON Schema output has `additionalProperties: false` everywhere and no EEO/work-auth keys.
- `test/unit/resume/verify.test.ts` — quote present → kept; absent → dropped; whitespace/case/dash/ligature
  normalization; value not inside its quote → dropped; required-field failure drops the item, optional field
  omitted; dropped counts per section (AC1).
- `test/unit/importer/diff.test.ts` (extend) — resume facts → adds/changes/no-ops, `links.linkedin`, quotes carried,
  ids stable for LinkedIn inputs, `voluntary.*`/`workAuthorization.*` changes refused by `applyChanges`, nothing
  applied without accepted ids (AC2).
- `test/unit/importer/store.test.ts` (extend) — per-source files, legacy LinkedIn proposal without `source` loads,
  prune removes both.
- `test/unit/llm/anthropic.test.ts` — request shape (model, adaptive thinking, explicit effort, base64 document
  block, json_schema format, fallback beta + `fallbacks: 'default'`); stop reasons `end_turn`/`refusal`/
  `max_tokens`/other; each typed SDK error class → `LlmError` kind; non-JSON output → `bad-output`; messages never
  contain document data.
- `test/unit/llm/claude-code.test.ts` — argv flags, stdin carries text, structured result parsed, `is_error`,
  non-zero exit, missing binary, timeout.
- `test/unit/resume/import.test.ts` — pipeline with a fake `LlmProvider` returning a fixed extraction (some quotes
  fabricated): proposal saved, profile file unchanged byte-for-byte, fabricated values absent, voluntary untouched.
- `test/unit/cli/import.test.ts` + `main.test.ts` (extend) — `import resume` default path / explicit path, missing
  file, `--accept all|ids`, interactive, `--json`, `--provider` validation, non-TTY saves only; stdout/stderr/log
  contain no resume text beyond the diff listing.
- `test/unit/portal/import.test.ts` (extend) — resume GET/POST import/accept/dismiss with fake provider, 409 while
  running, accept writes `.bak` and only chosen ids into the selected role, EEO untouched, errors mapped.
- `test/unit/config/config.test.ts` (extend) — `llm` defaults and validation.
- `test/integration/resume-import.test.ts` (Playwright, shared Chromium) — synthetic resume PDF in a temp home with
  a dummy profile; `apply import resume` via `main()` with the fake provider → proposal; portal Profile page shows
  "Proposed from your resume" with quotes; "Import resume" button flow; accept two items → profile has exactly
  those, `voluntary` identical, `.bak` exists; log/stderr scan for resume strings (AC1–AC3).
- `npm run check` (typecheck, lint, 100% per-file coverage) and `npm run pii-scan` (synthetic names like
  "Avery Example", `@example.test`, `555-01xx`).

## Risks

- **SDK surface drift** — `fallbacks`/beta flag typing or `zod`-v4 helper support may differ in the pinned SDK;
  fall back to `create` + own zod validation (same behaviour), verified by `tsc`. Server-side fallback is
  unavailable on Bedrock/Vertex — the tool only targets the first-party API.
- **Headless CLI flags** — `claude -p` flags and the JSON result field can change; pinned in one module, verified at
  implementation, covered by the fake-binary test, and the error message says which provider failed.
- **Quote check strictness** — pdf.js text order/spacing can differ from what the model quotes from the rendered
  PDF; normalization absorbs whitespace/dashes/ligatures, and the dropped count tells the candidate something was
  left out. False drops are acceptable (safe direction); false keeps are prevented by value-in-quote.
- **Cost/latency** — one Opus call per explicit import (tens of seconds); the portal shows progress and serializes
  imports.
- **PII** — resume bytes go only to the chosen provider on command; quotes live only in the 0600 proposal and the
  explicit diff display; covered by log-scan tests. Never committed: synthetic PDFs are generated in tests.
