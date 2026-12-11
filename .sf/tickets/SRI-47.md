# SRI-47 — Needs-input flow, answer prompt, `apply resume` and `apply status`

Builds on merged SRI-45 (`run`/`drive`/`needsInput` in `src/engine/run.ts`, `createRunCommand`, `main` with
`CommandOutcome` → `CliResult`), SRI-39 (`ApplicationStore`, `resumePoint`), SRI-32 (`saveAnswer`,
`normalizeQuestionKey`, `AnswerValueSchema`) and SRI-36 (`matchQuestion`, which already falls back to
`profile.answers` by normalized key). Scope R12, R23 (resume half), Q2.

What already exists: a driver's `needs-input` result already stops with outcome `needs-input` (exit 10), stores
redacted `pendingQuestions` and `lastResult`, and the CLI prints `pendingQuestions` (key, label, type, options,
required — no values). `applicationProfileFingerprint` excludes `answers`, so saving an answer does not trip
`resumePoint`'s "profile changed" check. Missing: resume (every run on an existing appId calls `store.restart`,
which drops progress), answer entry, status.

## Approach and files

- **`src/types.ts`** — add optional `resume?: { step: string; completedSteps: readonly string[] }` to `RunContext`.
  Drivers whose ATS keeps progress (Workday drafts) may skip ahead to `resume.step`; others re-run earlier steps,
  which R23 already requires to be idempotent (the engine's `saveStep` replaces a repeated step's fields).
- **`src/engine/run.ts`** — `RunOptions.resume?: boolean`. With `resume`, the input must be an appId; `openApplication`
  loads the state and calls `resumePoint(state, fingerprint, mode)` (profile changed / mode changed / finished →
  outcome `error`, step `resume`, before the lock and browser) instead of `store.restart`. It keeps
  `completedSteps`, `fields` and `currentStep`, clears `pendingQuestions` and `lastResult`, starts a new `session`,
  and passes `resume` into the `RunContext`. A killed run (no `review`, session without `endedAt`) is resumed the same
  way: `currentStep` is the interrupted step. The non-resume path (`apply <url>` / stage commands) is unchanged.
- **`src/engine/answers.ts`** (new, pure) —
  - `checkAnswer(question, raw): AnswerValue` — options present: the value must match an option (exact, else by
    `normalizeQuestionKey`), stored as the page's option text; `multiselect`/`checkbox` with options → non-empty
    string array of options; `checkbox` without options → boolean (accepts `true/false/yes/no`); `date` →
    `YYYY-MM-DD` that parses; `text`/`textarea` → trimmed non-empty string (empty allowed only when not required);
    `file` → an absolute path to a readable regular file. Errors name the question key, never the value.
  - `readAnswersFile(path, questions)` — JSON object of key → answer. Keys normalized; a key that is not pending is
    rejected (catches typos); every required pending question must be answered; nothing is saved unless all pass.
- **`src/cli/prompt.ts`** (new) — `promptAnswers(questions, io)` over `node:readline/promises` with injectable
  `input`/`output` (prompts go to stderr; stdout stays the JSON result). Options are shown as a numbered list
  (single number, or comma-separated numbers for multi); free text otherwise; invalid input re-asks with the
  validation message (bounded at 3 tries, then error). Uses `checkAnswer` for validation.
- **`src/cli/commands/resume.ts`** — `createResumeCommand(deps)`: load state (`ApplicationStore.load`; unknown appId →
  error). If `pendingQuestions` is non-empty: `--answers <file>` → `readAnswersFile`; else TTY (`io.isTTY`) →
  `promptAnswers`; else (non-TTY, no file) return `needs-input` exit 10 with the pending questions and a message to
  rerun with `--answers`, without opening a browser. Save each answer with `saveAnswer(profilePath, key, value)`,
  register the new values with the CLI redactor (`context.protect(values)`), reload the profile, then
  `run(appId, { until: 'review', resume: true, ... })`.
- **`src/cli/commands/status.ts`** — `createStatusCommand(deps)`: with no appId, `ApplicationStore.list()` (new:
  reads `applications/`, valid appIds only, unreadable/invalid state reported as `invalid`, no throw) → summaries
  `{ appId, ats, jobId, currentStep, lastResult, finished, updatedAt }`; with an appId → `{ appId, ats, currentStep,
  completedSteps, fields: [{step, key, label, status}], pendingQuestions: [{key, label, type, options}], lastResult }`.
  Human text on stderr via `message`; outcome kind `review`, step `status`, exit 0 (the SRI-45 precedent for
  non-apply success). Never reads screenshots/logs; state holds no values by construction.
- **`src/cli/commands/types.ts` / `src/cli/result.ts` / `src/cli/main.ts`** — `CommandOutcome`/`CliResult` gain optional
  `applications` / `application` (status payload, passed through `redactResult`). `main` gains `--answers <file>`
  (only valid with `resume`; the path is added to sensitive values), `MainDependencies.io` (`input`, `isTTY`) and
  `CommandContext.io` + `protect`. Update `USAGE`.

## Tests (100% per-file coverage)

- **Fake driver** (`test/fixtures/fake-driver/driver.ts`): the `needs-input` behaviour consults `matchQuestion('Notice
  period', profile)`; with a saved answer it fills `#summary` (or another text input in the generic form fixture) and
  yields `filled` for step `questions`, then review; without one it yields `needs-input` with key, label, type and
  options (a `select` question with options for the options assertion). It honours `ctx.resume` by skipping steps
  before `resume.step` and records the steps it ran for assertions.
- **`test/integration/resume.test.ts`** (headless Chromium, temp `JOB_APPLIER_HOME`, injected deps like
  `engine.test.ts`):
  - AC1: apply → exit 10, JSON `pendingQuestions` has key/type/options, stdout/stderr contain no profile values;
    state `pendingQuestions` saved, `currentStep` = `questions`.
  - AC2: `resume <appId> --answers answers.json` → profile file now has `answers["notice period"]`; the run resumes at
    `questions`, `completedSteps` kept, ends at review (exit 0); a second application (different jobId) with the same
    question reaches review with no needs-input.
  - AC3: TTY path through `main` with a fake stdin (`PassThrough`, `isTTY: true`) feeding an invalid then a valid
    choice; answer saved, review reached. Non-TTY without `--answers` → exit 10, no launch.
  - AC4: simulated kill — state written with `currentStep: 'details'`, `completedSteps: ['contact']`, session without
    `endedAt`, no `lastResult`; `apply resume` → driver context `resume.step === 'details'`, first step run is
    `details`, review reached, `contact` still completed.
  - Profile changed / mode changed / finished application → exit 1 before launch.
- **Unit**: `test/unit/engine/answers.test.ts` (every `checkAnswer` type branch, file errors: bad JSON, non-object,
  unknown key, missing required, invalid value — and no partial save), `test/unit/cli/prompt.test.ts` (fake streams:
  numbered choice, multi, boolean, retry then give up), `test/unit/cli/status.test.ts` (list empty/many/invalid
  entry, detail, unknown appId; asserts a profile-like value planted in a label is redacted and no field values
  exist), `test/unit/cli/resume.test.ts` (branches: unknown appId, no pending questions → run directly, answers file,
  TTY, non-TTY fallback), `main.test.ts` (`--answers` only with resume, result shape with `application(s)`),
  `store.test.ts` (`list`).
- `npm run check` (typecheck, lint, 100% per-file coverage) and the full integration suite.

## Risks

- **Resume vs. a fresh browser**: progress lives partly in the ATS page. Drivers re-run earlier steps idempotently
  unless their ATS keeps drafts; `ctx.resume` lets them skip. Documented on `RunContext.resume`.
- **Answer values leaking**: newly saved answers were not in `main`'s redactor; `protect()` adds them before the
  result is printed, and the engine's redactor is built from the reloaded profile.
- **Option redaction**: `redactResult` hides an option equal to a profile value; acceptable (no PII emitted), and the
  prompt shows options from state, not the redacted result.
- **`saveAnswer` rewrites the profile file** (atomic, keeps mode): tests use a temp profile only.
- **Result contract**: `applications`/`application` are optional additions to `CliResult`; existing fields unchanged.
