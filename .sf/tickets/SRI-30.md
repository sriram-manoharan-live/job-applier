# SRI-30 — Structured step logger with PII redaction

Depends on SRI-28 (merged: Node 23 native TS, erasable syntax only, Vitest 4 `unit`/`integration`
projects, 100% per-file v8 coverage on `src/**`). Scope R24, with R25 (file modes) and R27
(fixtures must not look like PII) as constraints.

## Approach

Three small modules in `src/log/`, no new dependencies.

### `src/log/redact.ts`
- `REDACTED = '[REDACTED]'`.
- `stringLeaves(value: unknown): string[]`: walks objects and arrays and returns every string
  leaf. Later tickets call it on the loaded profile. Guards against cycles with a `WeakSet`.
- `createRedactor(sensitive: Iterable<string>): (text: string) => string`
  1. Sensitive values: trim, drop duplicates, drop values shorter than `MIN_SENSITIVE_LENGTH`
     (3), so one-letter answers like `"Y"` do not blank every message. Sort longest first,
     regex-escape, join into one case-insensitive alternation, replace with `REDACTED`.
     Each value is also matched with its whitespace collapsed (`\s+`), so `"Jane  Doe"` matches
     `"Jane Doe"`.
  2. Then generic patterns, in this order:
     - email: `[\w.+-]+@[\w-]+(\.[\w-]+)+`
     - SSN-like: `\b\d{3}[- ]?\d{2}[- ]?\d{4}\b`
     - phone: optional `+`/country code, then 10 digits with optional `()`, space, `.`, `-`
       separators, plus 7-digit `NNN-NNNN`. Bounded with lookarounds so step durations and
       short ids are not touched.
  Sensitive values are replaced first so a profile phone in an odd format is still caught.

### `src/log/url.ts`
- `sanitizeUrl(raw: string): string`: parse with `URL`, return `origin + pathname`. This drops
  the query, the fragment and any `user:pass@`. Unparseable input returns `'[invalid-url]'`, so
  the raw string is never echoed.

### `src/log/logger.ts`
- Types:
  - `LogLevel = 'debug' | 'info' | 'warn' | 'error'`
  - `LogStatus = FieldStatus['status'] | 'started' | 'done' | 'failed' | 'blocked'`
  - `LogEvent = { step: string; fieldKey?: string; status?: LogStatus; durationMs?: number;
    url?: string; msg?: string }`. There is no `value` field. Object literals with extra keys
    fail to compile, and at run time the logger copies only these keys, so an extra `value`
    passed through a cast is dropped. A test covers that.
  - `LogSink = { write(line: string): void }`.
- `createLogger({ sink, sensitiveValues = [], level = 'info', now = () => new Date() })`
  returns `{ debug, info, warn, error }`, each `(event: LogEvent) => void`.
  - Builds a record `{ ts, level, step, fieldKey?, status?, durationMs?, url? , msg? }`.
  - `url` goes through `sanitizeUrl` first, then the redactor.
  - Every other string field (`step`, `fieldKey`, `msg`) goes through the redactor.
  - `durationMs` must be a finite number, otherwise it is omitted.
  - Writes `JSON.stringify(record) + '\n'`. Levels below the threshold are skipped.
- Sinks:
  - `fileSink(path)`: `appendFileSync(path, line, { mode: 0o600 })`, sync so lines are not lost
    on a crash and are written in order. The parent directory and its 0700 mode are the state
    store's job (SRI-39).
  - `consoleSink(stream = process.stderr)`: stderr, because stdout is reserved for the CLI's
    JSON result (SRI-33).
  - `memorySink()`: keeps `lines: string[]`. Used by tests and later callers.
- `src/log/index.ts`: barrel re-export.

## Tests (`test/unit/log/`)

- `redact.test.ts`
  - `stringLeaves` on nested objects and arrays, non-string leaves, `null`, and cycles.
  - Each pattern (email, phone formats, SSN with and without dashes) becomes `[REDACTED]`.
    Non-PII digits (`durationMs` style `1234`, years, step numbers) are left alone.
  - Values are matched case-insensitively, longest first (`"Jane Doe"` before `"Jane"`), and
    regex metacharacters are escaped (`"C++ (senior)"`). Short and empty values are ignored.
- `url.test.ts`
  - `https://x.example/a?email=a@example.com#f` gives `https://x.example/a` (acceptance
    criterion).
  - Userinfo is stripped. Invalid input gives `[invalid-url]`.
- `logger.test.ts`
  - Acceptance criterion: a synthetic profile with person, contact, address, links, work
    authorization, experience, education and answers. Its `stringLeaves` are passed as
    `sensitiveValues`. Every leaf is fed through every method (`debug`/`info`/`warn`/`error`)
    in every string slot (`step`, `fieldKey`, `msg`, `url` path and query). The test asserts
    that no leaf appears in any output line, and does not assume case.
  - The URL acceptance criterion through `logger.info({ url })`.
  - Field set and JSON-lines shape, with an injected clock. Level filtering. Non-finite
    `durationMs` is dropped. An extra `value` key passed through a cast is not written.
  - `fileSink` appends lines and the file has mode 0600 (tmp dir). `consoleSink` writes to an
    injected stream. Default stream is `process.stderr` (spy).
- 100% per-file coverage via `npm run check`.

## Risks / notes

- **R27 fixture scan (later ticket).** Test data must not look like real PII. Emails use
  `example.com`/`.example`, phones use 555-0100–0199, and SSN-like test strings are built at run
  time (`['123','45','6789'].join('-')`) so no literal sits in the repo.
- **Over-redaction.** The phone and SSN regexes may catch long numeric ids in messages. Logs only
  need step names, keys, statuses and timings, and `durationMs` is a number field that is never
  redacted, so this is acceptable.
- **Short sensitive values** (fewer than 3 characters, such as `"NY"` or `"M"`) are not redacted
  from free text. They are not identifying on their own, and the API cannot log field values
  anyway. This is documented in code.
- Out of scope: wiring the logger into the CLI and the state store (SRI-33, SRI-39), and creating
  the application directory.
