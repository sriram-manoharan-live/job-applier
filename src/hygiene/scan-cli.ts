import { execFile } from 'node:child_process';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  formatHits,
  isEnoent,
  loadDummyProfileValues,
  parseAllowlist,
  scanFiles,
  type AllowEntry,
} from './pii.ts';

const execFileAsync = promisify(execFile);

export const ALLOWLIST_FILE = '.pii-allowlist';

/** Runs `git <args>` in `cwd` and returns stdout. Injectable for tests. */
export type GitRunner = (args: string[], cwd: string) => Promise<Buffer>;

export const defaultGit: GitRunner = async (args, cwd) => {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    encoding: 'buffer',
    maxBuffer: 256 * 1024 * 1024,
  });
  return stdout;
};

function splitNul(buf: Buffer): string[] {
  return buf.toString('utf8').split('\0').filter((p) => p !== '');
}

export async function trackedFiles(cwd: string, git: GitRunner = defaultGit): Promise<string[]> {
  return splitNul(await git(['ls-files', '-z'], cwd));
}

const GITLINK_MODE = '160000';

/** Added, modified or type-changed staged paths, excluding submodules (gitlinks have no content to show). */
export async function stagedFiles(cwd: string, git: GitRunner = defaultGit): Promise<string[]> {
  // --raw -z prints `:<old mode> <new mode> <old sha> <new sha> <status>\0<path>\0` per file.
  const fields = splitNul(await git(['diff', '--cached', '--raw', '-z', '--no-renames', '--diff-filter=ACMT'], cwd));
  const files: string[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const newMode = (fields[i] as string).split(' ')[1];
    if (newMode !== GITLINK_MODE) files.push(fields[i + 1] as string);
  }
  return files;
}

/** The repo root, so paths and `.pii-allowlist` resolve the same from any subfolder. */
export async function repoRoot(cwd: string, git: GitRunner = defaultGit): Promise<string> {
  return (await git(['rev-parse', '--show-toplevel'], cwd)).toString('utf8').trim();
}

export async function loadAllowlist(cwd: string): Promise<AllowEntry[]> {
  try {
    return parseAllowlist(await readFile(path.join(cwd, ALLOWLIST_FILE), 'utf8'));
  } catch (e) {
    if (isEnoent(e)) return [];
    throw e;
  }
}

/** The staged `.pii-allowlist`, so the hook judges a commit by the allowlist that commit carries. */
export async function loadStagedAllowlist(root: string, git: GitRunner = defaultGit): Promise<AllowEntry[]> {
  const inIndex = splitNul(await git(['ls-files', '-z', '--', ALLOWLIST_FILE], root)).length > 0;
  return inIndex ? parseAllowlist((await git(['show', `:${ALLOWLIST_FILE}`], root)).toString('utf8')) : [];
}

async function isFile(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

type Sink = { write(s: string): unknown };

export type CliDeps = {
  out?: Sink;
  err?: Sink;
  cwd?: string;
  git?: GitRunner;
  /** Home root holding `dummy/profile.json`; defaults to the real one. */
  home?: string;
};

const USAGE = 'usage: pii-scan --tracked | --staged | <path>...\n';

/**
 * `--tracked`: every `git ls-files` path. `--staged`: the staged content (what would be committed),
 * judged by the staged `.pii-allowlist`. Both work from the repo root, wherever they are run.
 * Otherwise explicit paths relative to the working directory, each of which must be a file. Exit 1 on any hit; output is file:line and pattern only.
 */
export async function runPiiScan(argv: string[], deps: CliDeps = {}): Promise<number> {
  const out = deps.out ?? process.stdout;
  const err = deps.err ?? process.stderr;
  const cwd = deps.cwd ?? process.cwd();
  const git = deps.git ?? defaultGit;

  const mode = argv[0] ?? '';
  const isMode = mode === '--tracked' || mode === '--staged';
  if (isMode ? argv.length !== 1 : mode === '' || mode.startsWith('--')) {
    err.write(USAGE);
    return 2;
  }

  let root = cwd;
  let paths: string[];
  let allow: AllowEntry[];
  if (isMode) {
    root = await repoRoot(cwd, git);
    paths = mode === '--tracked' ? await trackedFiles(root, git) : await stagedFiles(root, git);
    allow = mode === '--staged' ? await loadStagedAllowlist(root, git) : await loadAllowlist(root);
  } else {
    // A mistyped path must not read as "clean".
    for (const p of argv) {
      if (!(await isFile(path.resolve(cwd, p)))) {
        err.write(`pii-scan: not a file: ${p}\n`);
        return 2;
      }
    }
    // Match the allowlist the way --tracked does: root-relative paths, root allowlist.
    root = await repoRoot(cwd, git).catch(() => cwd);
    // git reports the real path (macOS /var -> /private/var), so compare real paths.
    const realRoot = await realpath(root);
    paths = await Promise.all(
      argv.map(async (p) => path.relative(realRoot, await realpath(path.resolve(cwd, p))).split(path.sep).join('/')),
    );
    allow = await loadAllowlist(root);
  }

  const hits = await scanFiles(paths, {
    root,
    ...(mode === '--staged' ? { readFile: (p: string) => git(['show', `:${p}`], root) } : {}),
    extraValues: await loadDummyProfileValues(deps.home),
    allow,
  });

  if (hits.length === 0) {
    out.write(`pii-scan: ${paths.length} files clean\n`);
    return 0;
  }
  err.write(`pii-scan: PII-like content found (values are not shown):\n${formatHits(hits)}\n`);
  return 1;
}
