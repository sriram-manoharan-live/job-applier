# SRI-29 — ~/.job-applier layout, 0700/0600 mode enforcement, atomic file writes

Depends on SRI-28 (merged: Node 23.6 native TS, Vitest 4 `unit`/`integration` projects, 100% per-file
coverage). Blocks SRI-33 (CLI calls the startup routine), SRI-39 (state store uses `writeFileAtomic`),
SRI-40 (browser profile and screenshots live under the home). Scope refs: R23, R25.

## Approach

New directory `src/home/` with four small modules. Everything takes the root (or env) as a parameter
so tests run against a temp home and never touch the real `~/.job-applier`.

### `src/home/layout.ts`
- `SUBDIRS = ['applications', 'browser', 'captures', 'debug'] as const`.
- `resolveHomeRoot(env = process.env): string`: `JOB_APPLIER_HOME` if set and non-empty
  (`path.resolve`d to absolute), else `path.join(os.homedir(), '.job-applier')`.
- `homePaths(root)`: `{ root, applications, browser, captures, debug }`, absolute paths.
- `ensureHome(root): Promise<HomePaths>`: `mkdir(…, { recursive: true, mode: 0o700 })` for the root
  and each subdir. It does not chmod existing directories: a directory that is already too loose is
  reported by the mode check, not silently fixed (R25 says refuse with a fix-it message).

### `src/home/modes.ts`
- `assertSecureModes(root): Promise<void>`: walks the tree with `readdir({ withFileTypes })` and
  `lstat`. It never follows symlinks.
  - Directory: insecure if `mode & 0o077`. Fix-it: `chmod 700 '<path>'`.
  - Regular file: insecure if `mode & 0o077`. Fix-it: `chmod 600 '<path>'`. "Looser than 0600" means
    any group or other bit. An owner exec bit is not a confidentiality leak and is not flagged.
  - Symlinks, sockets and FIFOs are skipped. Chromium's profile has a `SingletonLock` symlink and a
    `SingletonSocket`, and their modes carry no meaning.
  - The root is `stat`ed, so it follows a symlinked root. A missing root throws a clear error.
- It collects every offender and then throws `InsecureHomeError` (with `offenders: {path, kind, mode}[]`).
  The message lists up to 20 offenders, each with its exact `chmod` command, plus a one-line
  catch-all fix `chmod -R go-rwx '<root>'`.
- Paths are single-quoted for the shell (`'` → `'\''`), so the command copy-pastes safely.

### `src/home/atomic.ts`
- `writeFileAtomic(target, data: string | Uint8Array): Promise<void>`:
  1. The temp file is `<dir>/.<base>.<pid>.<random hex>.tmp`, in the same directory so the rename stays
     on one filesystem.
  2. It is opened with flags `wx` and mode 0o600, then `fh.chmod(0o600)` sets the mode explicitly,
     whatever the umask.
  3. `fh.writeFile(data)`, `fh.sync()`, close, `rename(temp, target)`.
  4. On any failure: close the handle if it is open, `rm(temp, { force: true })`, and rethrow. The target
     is never opened for writing, so it either keeps its old content or stays absent.
- Testability: an optional internal `deps` argument (`{ rename }`, default `fs.promises.rename`) lets
  tests fail the step just before the rename without module mocking.
- After the rename, the directory is fsynced on a best-effort basis (added in the advisor stage; made
  best-effort in code review). A failing directory fsync never turns a completed write into a
  rejection. The temp name keeps at most 64 characters of the target's name, staying under NAME_MAX.

### `src/home/startup.ts`
- `startHome({ env?, umask? } = {}): Promise<HomePaths>`, the routine the CLI (SRI-33) calls first:
  1. `process.umask(0o077)`. `umask` is injectable for tests, and defaults to `process.umask`.
     Playwright screenshots, Chromium profile files and logs are then created 0600/0700.
  2. `resolveHomeRoot(env)`, then `ensureHome(root)`, then `assertSecureModes(root)`.
  3. It returns the paths.
- Not wired into `src/cli/main.ts` here. SRI-33 owns the CLI skeleton and its startup order. Wiring it
  now would also make `--version` touch the real home in the integration test.

No index/barrel file: it would need coverage and nothing imports it yet.

## Tests (`test/unit/home/*.test.ts`, each in an `mkdtemp` home, removed in `afterEach`)
- `layout.test.ts`
  - Env override, relative override resolved, and an empty value falling back to `os.homedir()`.
  - `ensureHome` creates the root plus the 4 subdirs at 0700, checked with `fs.stat` (AC1). It runs
    under a permissive umask too (umask 0o022 set and restored), which proves `mode` plus umask still
    yield 0700 because 0o700 & ~0o022 = 0o700.
  - It is idempotent, and it does not change the mode of an existing loose dir.
- `modes.test.ts`
  - A fresh tree passes.
  - A subdir chmod 0755 throws `InsecureHomeError` whose message contains `chmod 700 '<that dir>'` (AC2).
  - A file at 0644 gives `chmod 600 '<file>'`, and a loose root is reported too.
  - Nested walk, a symlink to a loose target, and a Unix socket (via `net.createServer().listen(path)`)
    are all ignored.
  - A path with a single quote is quoted correctly.
  - More than 20 offenders: the list is truncated with "…and N more" and still has the `-R` fix.
  - A missing root rejects.
- `atomic.test.ts`
  - Creates a new file with content and mode 0600, checked with `fs.stat`, even with umask 0o022.
  - Replaces an existing 0644 file, which ends up 0600.
  - String and `Uint8Array` data.
  - Injected `rename` throws: the existing target keeps its old content, an absent target stays absent,
    no `.tmp` files are left in the dir, and the error propagates (AC3).
  - Writing into a missing directory rejects with no leftovers. This covers the open-failure branch.
- `startup.test.ts`
  - With the real `process.umask` (saved and restored in `afterEach`), `startHome` sets umask 0o077.
  - A later plain `fs.writeFile` in the home is 0600 and `fs.mkdir` is 0700, and a second `startHome`
    passes (AC5).
  - `startHome` on a home with a 0755 subdir rejects with the chmod fix-it.
  - The default-args path uses an injected env so the real home is never touched.
- Coverage stays at 100% per file (AC4). Run `npm run check`.

## Risks
- **`process.umask` in Vitest workers.** Setting it throws inside `worker_threads`. Vitest 4 defaults
  to the `forks` pool, so it works. Tests save and restore the umask because other tests in the same
  fork share it. If the pool ever changes, the injectable `umask` keeps the unit tests valid.
- **Temp dir on macOS** is `/var/folders/...`, which may be a `/private` symlink. Tests compare modes,
  not resolved paths, and the fix-it assertions use the same path string the code reports.
- **Chromium profile contents** (SRI-40): sockets and symlinks are skipped. If Chromium writes files
  with 0644 despite the umask, the startup check will catch it. SRI-40 should verify that once.
- **Ownership** (a file in the home owned by another uid) is not checked. It is out of scope for R25,
  and a follow-up can be opened if needed.
- **Windows** has no POSIX modes. The project targets macOS and the Linux CI, so it is not handled.
