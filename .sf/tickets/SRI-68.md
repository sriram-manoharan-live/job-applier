# SRI-68 — Application tracker: lifecycle statuses, event timeline, `apply list` / `apply mark` / `apply show`

Builds on merged SRI-39 (`ApplicationStore`, per-app `state.json` with `lastResult`/`finished`, `appendAudit`
with the `audit.log.guard` tryLock pattern, `writeFileAtomic`, `openPrivateFile`/`readPrivateFile`), SRI-47
(`apply status`/`apply resume`, needs-input recording in `engine/run.ts`) and SRI-51 (submission gate:
`attemptSubmit` writes `finished: true, lastResult: submitted` and audit entries). Scope R23, R36. Later tickets
(SRI-70 mail monitor, SRI-71 portal, SRI-74 LinkedIn import) consume the tracker API, so it lives in its own module
with a small, stable surface.

## Decisions (made without asking)

- **Status set** (exact strings): `draft, needs-input, blocked, at-review, submitted, confirmed, assessment,
  interview, offer, rejected, withdrawn, applied-elsewhere`.
- **Transition table** (`src/tracker/lifecycle.ts`, a `Record<Status, readonly Status[]>`):
  - pre-submit `draft | needs-input | blocked | at-review` → any of those four (a re-run can move back and forth),
    `submitted`, `withdrawn`.
  - `submitted` → `confirmed, assessment, interview, offer, rejected, withdrawn`.
  - `confirmed` → `assessment, interview, offer, rejected, withdrawn`.
  - `assessment` → `interview, offer, rejected, withdrawn`; `interview` → `assessment, offer, rejected, withdrawn`
    (a second round is a same-status event, see below).
  - `applied-elsewhere` → `confirmed, assessment, interview, offer, rejected, withdrawn`.
  - `offer` → `withdrawn` (candidate declines); `rejected`, `withdrawn` terminal.
  - **Same-status** is not a transition: it appends an event without changing status (second interview, repeated
    needs-input). Anything else → `InvalidTransition` with message
    `Cannot move <appId8> from <from> to <to>; allowed: <list>`.
  - `applied-elsewhere` is only an *initial* status (import), never a target of `mark`/the pipeline.
- **Pipeline outcome → status/event** (`lastResult.status` → tracker): `needs-input` → `needs-input`; `blocked`,
  `unsupported` → `blocked`; `review` → `at-review` (only when `step === 'review'`; `fill`-only stage stays
  `draft`); `submitted` → `submitted`; `error` → event `error` only, status unchanged. Creating an application →
  entry in `draft` with event `created`. Event `type` is the outcome name (`created|needs-input|blocked|unsupported|
  at-review|error|submitted|status`), `source` `cli` for pipeline/`mark`, `ref` = the step (pipeline) or
  `mark` (manual). A pipeline outcome that the table would refuse (e.g. a stale `needs-input` arriving after a
  manual `withdrawn`) records the event but keeps the status, so the pipeline never throws on tracker grounds.
- **Company / title**: no current module extracts either. `company` = `target.boardToken ?? target.tenant ??`
  first host label (same rule as the SRI-51 submit confirmation; reuse/extract that helper rather than copy).
  `title` optional/`null` until metadata or the import supplies it (`upsert` accepts it). Job URL = `applyUrl`
  with search and hash stripped.
- **Notes** (`mark --note`): stored on the event (`note`, ≤ 500 chars) in tracker.json only; never logged,
  redacted from CLI output like any other text via the existing redactor.
- **Tracker writes are best effort from the pipeline**: a failed tracker update logs a warning to the step log
  and never changes the run outcome (the tracker is rebuildable). `mark` failures are real errors.

## Approach and files

### `src/tracker/` (new)
- `lifecycle.ts` — `STATUSES`, `Status`, `TRANSITIONS`, `canTransition(from, to)`, `assertTransition`,
  `InvalidTransition`, `statusForOutcome(lastResult)`.
- `schema.ts` — zod: `eventSchema {type, at, source: 'cli'|'portal'|'mail'|'import', ref?, note?, status?}`,
  `entrySchema {appId, ats, company, title|null, jobUrl, status, createdAt, updatedAt, events[]}`,
  `trackerSchema {schemaVersion: 1, applications: Record<appId, entry>}`. No candidate data fields; strict objects
  so nothing extra is persisted. Message refs (e.g. Gmail message id) go in `ref`, never bodies.
- `store.ts` — `Tracker` class over `<home>/tracker.json` (0600 via `writeFileAtomic`; read via
  `readPrivateFile`). Every mutation runs under an exclusive lock on `tracker.json.guard` (same tryLock polling as
  `appendAudit`; extract a shared `withFileLock(path, fn)` into `state/files.ts` and use it in both). API:
  `load()`, `list({status?})` (newest `updatedAt` first), `get(appId)`, `upsert(state)` (from `ApplicationState`),
  `recordOutcome(state, source='cli')`, `mark(appId, status, {note, source})`, `rebuild()`.
  - Missing file → `rebuild()` then write. Invalid JSON/schema → rename to `tracker.json.corrupt-<epochms>`
    (0600 kept) and rebuild; reported once on stderr by the CLI via a returned `recovered` flag.
  - `rebuild()` — from `ApplicationStore.list()` (skips unreadable) + parsed `audit.log` lines (ignore invalid
    lines): status from `lastResult` / `finished` (finished or any `submitted` audit entry → `submitted`),
    events: `created` at `createdAt`, the last outcome at `updatedAt`, and one `submitted` per audit entry with its
    timestamp, `source: 'cli'`, `ref: 'rebuild'`. Audit-only apps (state pruned) are rebuilt as `submitted` with
    ats/jobId only (`company` from ats, `jobUrl` unknown → schema allows `null`).
- `index.ts` — exports.

### Pipeline hooks
- `src/engine/run.ts` — after `store.create`/`restart`, `tracker.upsert`; in `record()` when `progress.lastResult`
  is set, `tracker.recordOutcome(app.state)` (best effort, warn on failure). Tracker injected through `EngineDeps`
  (default `new Tracker(home)`), so unit tests can fake it.
- `src/submission/session.ts` — after the `finished: true` update, `recordOutcome` (submitted).

### CLI
- `src/cli/commands/list.ts`, `mark.ts`, `show.ts` (factory functions with injectable `home`/`now` like
  `prune.ts`), registered in `commands/index.ts`.
  - `list [--status s] [--json]` — validates `--status` against `STATUSES`; text table
    `appId(12)  status  company  title  updated`; JSON result gets `tracked: TrackerEntry[]` (events omitted).
  - `mark <appId> <status> [--note text]` — `mark` refuses unknown status, unknown appId and invalid transitions
    (exit 1, clear message); result `tracked: [entry]`.
  - `show <appId>` — entry with full timeline (`at  type  status  source  ref  note`).
- `src/cli/main.ts` — add `list|mark|show` to `COMMANDS`, options `status` (string) and `note` (string), with
  validation (`--status` only with list, `--note` only with mark, arg counts), USAGE lines.
- `src/cli/commands/types.ts`, `src/cli/result.ts` — `tracked?: TrackerEntry[]` / `trackerEntry?` on outcome and
  CliResult; `status` key inside tracker entries is a contract field (already in `CONTRACT_FIELDS`).
- Note on naming: positional `list`/`mark`/`show` can no longer be a bare URL shorthand target — they are not URLs,
  so no conflict.

## Tests (100% per-file coverage is enforced)

- `test/unit/tracker/lifecycle.test.ts` — the full table (every allowed pair true, a sample of refused pairs incl.
  terminal → anything, `applied-elsewhere` as target), same-status, `statusForOutcome` for every `lastResult`.
- `test/unit/tracker/store.test.ts` (temp home) — create/upsert, recordOutcome per outcome, refused pipeline
  transition keeps status + adds event, mark with note, file mode 0600 + atomic (no partial on injected rename
  failure), concurrent marks under the lock, missing file → rebuild from state + audit (incl. pruned audit-only app),
  corrupt JSON and schema-invalid file → moved aside + rebuilt, URL query/hash stripped, no extra keys persisted.
- `test/unit/cli/tracker-commands.test.ts` — list (empty, filtered, invalid status, JSON), mark (ok, unknown appId,
  invalid transition, invalid status, note), show (timeline, missing), and `main` argument validation.
- `test/integration/tracker.test.ts` — fixture pipeline run (Greenhouse fixture with dummy profile via the engine
  deps the existing `engine.test.ts`/`resume.test.ts` use): needs-input → resume → at-review, a blocked fixture,
  then `mark` submitted→interview→offer, asserting tracker.json status + events at each step; delete tracker.json
  and `apply list` rebuilds it. Submitted outcome via the existing submit test harness (mock submit, no real ATS).

## Risks

- `rebuild` cannot recover manual marks or notes (they live only in tracker.json); recorded in a code comment and
  a test. Accepted, since the file is atomic and 0600 and corrupt files are moved aside, not deleted.
- Lock contention between a held review session and `mark`: same short tryLock poll as the audit log; operations
  are tiny.
- Adding `record()` hooks must not change existing engine test expectations; tracker failures are swallowed with a
  warning, and existing tests run against a temp home so the default tracker writes harmlessly.
- 100% coverage per file: keep the tracker module small and injectable.
