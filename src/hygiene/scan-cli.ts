import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  formatHits,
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

export async function stagedFiles(cwd: string, git: GitRunner = defaultGit): Promise<string[]> {
  return splitNul(await git(['diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR'], cwd));
}

export async function loadAllowlist(cwd: string): Promise<AllowEntry[]> {
  try {
    return parseAllowlist(await readFile(path.join(cwd, ALLOWLIST_FILE), 'utf8'));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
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
 * `--tracked`: every `git ls-files` path. `--staged`: the staged content (what would be committed).
 * Otherwise explicit paths. Exit 1 on any hit; output is file:line and pattern only.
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

  const staged = mode === '--staged';
  const paths = mode === '--tracked' ? await trackedFiles(cwd, git) : staged ? await stagedFiles(cwd, git) : argv;

  const hits = await scanFiles(paths, {
    root: cwd,
    ...(staged ? { readFile: (p: string) => git(['show', `:${p}`], cwd) } : {}),
    extraValues: await loadDummyProfileValues(deps.home),
    allow: await loadAllowlist(cwd),
  });

  if (hits.length === 0) {
    out.write(`pii-scan: ${paths.length} files clean\n`);
    return 0;
  }
  err.write(`pii-scan: PII-like content found (values are not shown):\n${formatHits(hits)}\n`);
  return 1;
}
