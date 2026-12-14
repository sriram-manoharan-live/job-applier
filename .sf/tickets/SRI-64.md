# SRI-64 — Live submit to a candidate-owned test job board (R33)

Builds on merged SRI-63 (drivers' `submitApplication`, `submission/gate.ts` `refusal()`, `apply submit`, the
Gmail code reader with `subject`/sender policy, audit log, per-step screenshots) and SRI-57 (the six author test
links in `.sf/scope.md` under "Test links provided by the author:", read by `test/unit/hygiene/workday-links.test.ts`).

What exists today that matters:
- A non-dummy profile with `--live` may already submit anywhere (after R17). Nothing marks a profile as "test-owned"
  and nothing ties a profile to a board.
- `config.json` (`src/config/config.ts`) is a loose zod schema with atomic `updateConfig`; `AtsTarget` carries
  `ats`, `boardToken` (Greenhouse board token / Ashby org), `jobId`, `applyUrl`.
- `main.ts` loads the profile from `--profile <path>` (`fileSource`) and sets `mode`; the engine resolves the target
  in `run.ts` before any browser opens; `apply submit` reads the stored `state.target`.
- There is no `sf question` command, so "a decision" = the stage's interactive question to the candidate (see the
  decision gate below).

## Decisions (taken without asking, per the stage rules)

1. **What makes a profile "test-owned".** Either holds → test-owned (both checked, so neither alone can be dropped
   to escape the binding):
   - the profile file has `"testOwned": true` (new optional schema key), or
   - the `--profile` path, after `realpath`, lies inside `<home>/test-owned/`.
   New `src/profile/owned.ts`: `isTestOwned(profile, source, home)`.
2. **The binding** lives in `config.json` as
   `ownedBoard: { ats: 'greenhouse' | 'ashby', board: string, jobUrl: string, confirmedAt: ISO }` (strict schema,
   board = `SAFE`-style slug, lower-cased). Helpers `loadOwnedBoard(home)` / `saveOwnedBoard(home, binding)` via the
   existing `updateConfig` (other keys kept, 0600, atomic).
3. **`apply owned bind <url>`** (new `src/cli/commands/owned.ts`): resolves the URL with the normal resolver, accepts
   only Greenhouse or Ashby with a board token, prints `ats` + board + job ID, and stores the binding only after the
   candidate types `yes` on a TTY (non-TTY → refused, no flag to skip: the binding is the candidate's confirmation).
   `apply owned status` prints the binding (board/ats only). This is how AC1 is recorded.
4. **Enforcement — one function, three call sites.** `ownedTargetRefusal({ testOwned, binding, target })` in
   `src/submission/owned.ts` returns a refusal string unless `target.ats === binding.ats` and
   `target.boardToken.toLowerCase() === binding.board` (exact; no suffix/prefix matching). No binding → refused.
   Applied in **every mode, dry-run included** ("never use this profile on employer postings"):
   - `run.ts`, right after resolve and before metadata, lock or browser → `{ kind: 'blocked', step: 'owned-board' }`
     with a clear message (exit code per existing blocked mapping);
   - `refusal()` in `submission/gate.ts` gains `owned?: { testOwned, binding }` and checks it first;
   - `apply submit` passes it (and audits the refusal like the others).
   `main.ts` computes `testOwned` once and puts it on `CommandContext` (`owned?: { testOwned: true; binding }`),
   so handlers cannot forget to look.
5. **The test identity file** `~/.job-applier/test-owned/profile.json` (`dummy: false`, `testOwned: true`, fictional
   person, a plus-addressed Gmail alias) is created during QA with the candidate's confirmation, never in git. A
   committed example with placeholder values goes in `test/fixtures/profiles/test-owned.example.json` (PII-scan clean).
   `.gitignore` already excludes the home dir; add `test-owned/` defensively.
6. **Verification mail with plus-addressing.** The reader's recipient/sender policy must accept codes sent to
   a plus-addressed Gmail alias (Gmail delivers to the base inbox). Check the reader's `to:` handling; if it matches
   the profile email exactly, normalise the `+tag` for Gmail only, with a unit test.

## Decision gate (needs the candidate)

The owned board URL and the test identity must come from the candidate. `implement` builds and tests everything with
a fake binding and loopback/fixture targets; it does not need the URL. The **qa stage** performs the real run and
must first ask the candidate (interactive question, workspace red) for: (a) the owned board job URL, (b) confirmation
to create the test-owned profile with their plus-address. If the project is not in interact mode at qa, report
`qa fail --note "needs owned board URL from candidate"` rather than guess. No employer posting is ever used.

## Tests

- **Unit `test/unit/profile/owned.test.ts`**: `isTestOwned` — flag only, path only (incl. symlink into/out of
  `test-owned/`, `..` tricks), neither.
- **Unit `test/unit/submission/owned.test.ts`** (AC2): matching board allowed; refused for no binding, other ATS,
  other board, case/whitespace variants, `boardToken` absent (Workday/Jobvite), lookalike boards (`ownedX`,
  prefix/suffix), and for **each of the six author test links** parsed from `.sf/scope.md` with `parseAtsUrl`
  (offline, same reader as the hygiene test).
- **Unit `test/unit/config`**: `ownedBoard` round-trip, invalid shapes refused, other keys preserved.
- **Unit `refusal()`**: test-owned + non-owned target → refused even in live with valid confirmation; non-test-owned
  profiles unchanged (existing gate tests stay green).
- **CLI `test/unit/cli/owned.test.ts`**: `bind` stores only after `yes`, refuses non-TTY, refuses Workday/Jobvite/
  hackajob URLs, `status` output has no email/path.
- **Integration `test/integration/owned-board.test.ts`**: `main(['<employer url>', '--profile', <tmp home>/test-owned/
  profile.json, '--live'])` with injected resolver → blocked at `owned-board`, no browser launched, no lock taken;
  same for `--json` and dry-run. Owned target (injected resolve to the fixture server, `boardToken` = bound board)
  → run proceeds past resolve. `apply submit` on a stored non-owned app with the test-owned profile → refused + audited.
- **QA (qa stage, AC3/AC4)**: real run on the owned board — `apply <owned url> --profile …/test-owned/profile.json
  --live`, `apply resume --answers dummy.json`, Gmail code via orca, `apply submit --company --job-id`, screenshot per
  step, audit entry, candidate confirms arrival. Report via `sf qa-report` with statuses + local screenshot paths only.

## Risks

- **Real submission**: only to the candidate's own board; the refusal runs before any browser opens, in every mode,
  and again at submit. Any doubt → refuse.
- **Ashby org vs board token naming**: Ashby `jobs.ashbyhq.com/<org>` → `boardToken` = org; confirm the resolver sets
  it for both `/<org>/<id>` and `/<org>/<id>/application` forms (test both).
- **Gmail plus-address** may break the code reader's recipient check — decision 6.
- **Candidate availability**: the live run (AC1, AC3) is blocked until the candidate supplies the URL; code and
  automated tests are not.
- Captcha on a trial board (Ashby/Greenhouse invisible reCAPTCHA, see SRI-93) could stop the live run with exit 20;
  that is recorded, never bypassed.
