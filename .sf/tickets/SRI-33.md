# SRI-33 — CLI skeleton, exit codes, JSON results, startup checks

Depends on SRI-32 (profile loader and `isDryRun`), SRI-29 (secure home startup), and SRI-30
(structured redacting logger); all three are merged and their modules are present on this branch.
Scope refs: R1, R2, §Data and interfaces.

## Approach

Keep `src/cli/main.ts` as the tested dispatch boundary. Call the home startup routine before
argument parsing or command dispatch, except for help/version only if the acceptance contract or
project scope explicitly treats them as startup-free; resolve that behavior consistently in CLI
tests. Parse the documented flags and positionals with `node:util.parseArgs`, reject unknown or
malformed arguments with exit 1, and keep command handlers injectable through a registry. Provide
one small stub module per command under `src/cli/commands/`; unwired handlers return a clear
not-implemented error. Use the shared `Outcome`/`ExitCode` contracts from `src/types.ts`.

Load the selected profile after secure startup. Derive run mode from `isDryRun(profile)` so a dummy
profile always remains dry-run even when a live-mode flag is supplied; do not add a CLI override for
that invariant. For `--json`, map each handler outcome to the documented result shape
`{ appId, status, mode, step, exitCode, pendingQuestions?, blocked?, screenshotDir }`. Keep stdout for
the result and use stderr for diagnostics. Construct the redacting logger with the profile's
`stringLeaves` as sensitive values and use that same value set to strip/refuse profile data in JSON
output; never serialize the profile itself.

## Files

- `src/cli/main.ts`: startup ordering, argument parsing, profile/dry-run setup, dispatch, outcome to
  exit-code conversion, and JSON result printing.
- `src/cli/commands/*.ts`: one stub/handler per top-level and nested command (`apply`, `resolve`,
  `detect`, `fill`, `review`, `submit`, `status`, `resume`, `capture`, `prune`), designed for later
  tickets to replace only their own handler.
- `src/cli/result.ts` (or equivalent focused module): result contract, outcome mapping, and profile
  value redaction guard if this keeps `main.ts` small and independently testable.
- `test/unit/cli/`: cover parser, registry dispatch, every outcome and JSON result, dummy-profile
  live request, startup failure, and command stubs. Update `test/integration/bin.test.ts` only for
  entry-shim behavior that cannot be covered at the unit boundary.

## Tests

- Stub registry handlers exercise all five outcome kinds and assert exit codes 0/10/20/30/1.
- For every outcome, `--json` emits valid JSON with the documented keys/values, sends no JSON to
  stderr, and excludes all sensitive profile string leaves. Include nested pending questions and
  blocked detail coverage where applicable.
- Dummy profile plus any attempted live request produces a dry-run result; ordinary profiles follow
  the supported mode behavior.
- Startup is invoked before parsing/dispatch, and an insecure 0755 home exits 1 with the exact
  fix-it message. Use injected startup/profile/registry dependencies and a temporary home so tests
  never touch the real home.
- Cover command forms and flags: `apply <url>`, nested `apply resolve|detect|fill|review|submit
  <url|appId>`, `status [appId]`, `resume <appId>`, `capture <url>`, `prune --older-than <d>`,
  `--profile`, `--json`, `--version`, and `--help`; malformed or unsupported forms exit 1.
- All CLI source files meet the repository's 100% per-file coverage gate, excluding the bin entry
  shim as specified. Run `npm run check` during implementation.

## Risks

- **Sensitive data in JSON output or diagnostics:** centralize serialization and pass profile leaves
  to the redaction guard/logger; test with distinctive synthetic values and ensure errors do not echo
  argument/profile contents.
- **Startup ordering versus help/version:** the home startup routine sets umask and performs security
  checks; choose one documented behavior and pin it with tests so command behavior is predictable.
- **Future command ownership:** keep each stub independent and registry-injected; avoid putting
  command logic in the dispatcher so follow-on tickets can wire handlers without modifying this
  foundation.
