import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  loadAllowlist,
  loadStagedAllowlist,
  repoRoot,
  runPiiScan,
  stagedFiles,
  trackedFiles,
  type GitRunner,
} from '../../../src/hygiene/scan-cli.ts';

const sh = promisify(execFile);
// Built at runtime so the repo-wide scan does not flag this file.
const badEmail = ['jane', 'gmail.com'].join('@');

function sinks() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, deps: { out: { write: (s: string) => out.push(s) }, err: { write: (s: string) => err.push(s) } } };
}

describe('pii-scan CLI', () => {
  let dir: string;
  let home: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'pii-cli-'));
    home = await mkdtemp(path.join(tmpdir(), 'pii-home-'));
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  });

  it('passes explicit clean paths', async () => {
    await writeFile(path.join(dir, 'a.txt'), 'someone@example.com 555-0142');
    const s = sinks();
    expect(await runPiiScan(['a.txt'], { ...s.deps, cwd: dir, home })).toBe(0);
    expect(s.out.join('')).toContain('1 files clean');
  });

  it('fails with file:line and pattern but never the value', async () => {
    await writeFile(path.join(dir, 'a.txt'), `fine\n${badEmail}\n`);
    const s = sinks();
    expect(await runPiiScan(['a.txt'], { ...s.deps, cwd: dir, home })).toBe(1);
    const text = s.err.join('');
    expect(text).toContain('a.txt:2  email');
    expect(text).not.toContain('jane');
    expect(text).not.toContain('gmail');
  });

  it('applies .pii-allowlist from the working directory', async () => {
    await writeFile(path.join(dir, 'a.txt'), badEmail);
    await writeFile(path.join(dir, '.pii-allowlist'), 'a.txt:email\n');
    expect(await runPiiScan(['a.txt'], { ...sinks().deps, cwd: dir, home })).toBe(0);
  });

  it('flags the dummy profile values found under the home, without printing them', async () => {
    await mkdir(path.join(home, 'dummy'));
    await writeFile(path.join(home, 'dummy/profile.json'), JSON.stringify({ person: { firstName: 'Zebulon' } }));
    await writeFile(path.join(dir, 'a.txt'), 'hello Zebulon');
    const s = sinks();
    expect(await runPiiScan(['a.txt'], { ...s.deps, cwd: dir, home })).toBe(1);
    expect(s.err.join('')).toContain('a.txt:1  profile-value');
    expect(s.err.join('')).not.toContain('Zebulon');
  });

  it('matches explicit paths against the root allowlist when run from a subfolder of a repo', async () => {
    await sh('git', ['init', '-q'], { cwd: dir });
    await mkdir(path.join(dir, 'sub'));
    await writeFile(path.join(dir, 'sub/a.txt'), badEmail);
    await writeFile(path.join(dir, '.pii-allowlist'), 'sub/a.txt:email\n');
    const s = sinks();
    expect(await runPiiScan(['a.txt'], { ...s.deps, cwd: path.join(dir, 'sub'), home })).toBe(0);
  });

  it('--staged includes type changes', async () => {
    const calls: string[][] = [];
    const git: GitRunner = async (args) => {
      calls.push(args);
      return Buffer.from('');
    };
    await stagedFiles(dir, git);
    expect(calls[0]).toContain('--diff-filter=ACMT');
  });

  it.each([['missing.txt'], ['.']])('rejects %s, which is not a file, instead of passing it', async (p) => {
    const s = sinks();
    expect(await runPiiScan([p], { ...s.deps, cwd: dir, home })).toBe(2);
    expect(s.err.join('')).toContain(`not a file: ${p}`);
  });

  it.each([[[]], [['--bogus']], [['--tracked', 'extra']], [['--staged', 'a']]])('prints usage for %j', async (argv) => {
    const s = sinks();
    expect(await runPiiScan(argv, { ...s.deps, cwd: dir, home })).toBe(2);
    expect(s.err.join('')).toContain('usage:');
  });

  it('--tracked scans git ls-files output from the repo root, with the root allowlist', async () => {
    const calls: string[][] = [];
    const sub = path.join(dir, 'sub');
    await mkdir(sub);
    const git: GitRunner = async (args, cwd) => {
      calls.push([cwd, ...args]);
      return Buffer.from(args[0] === 'rev-parse' ? `${dir}\n` : 'a.txt\0b.txt\0gone.txt\0');
    };
    await writeFile(path.join(dir, 'a.txt'), badEmail);
    await writeFile(path.join(dir, 'b.txt'), badEmail);
    await writeFile(path.join(dir, '.pii-allowlist'), 'b.txt:email\n');
    const s = sinks();
    expect(await runPiiScan(['--tracked'], { ...s.deps, cwd: sub, home, git })).toBe(1);
    expect(calls).toEqual([
      [sub, 'rev-parse', '--show-toplevel'],
      [dir, 'ls-files', '-z'],
    ]);
    expect(s.err.join('')).toContain('a.txt:1  email');
    expect(s.err.join('')).not.toContain('b.txt');
  });

  it('--staged reads staged content and the staged allowlist from the index', async () => {
    const calls: string[][] = [];
    const index: Record<string, string> = { 'a.txt': badEmail, 'b.txt': badEmail, '.pii-allowlist': 'b.txt:email\n' };
    const git: GitRunner = async (args) => {
      calls.push(args);
      if (args[0] === 'rev-parse') return Buffer.from(dir);
      if (args[0] === 'ls-files') return Buffer.from('.pii-allowlist\0');
      if (args[0] === 'show') return Buffer.from(index[(args[1] as string).slice(1)] as string);
      return Buffer.from(':000000 100644 0 1 A\0a.txt\0:000000 100644 0 1 A\0b.txt\0:000000 160000 0 1 A\0sub\0');
    };
    await writeFile(path.join(dir, 'a.txt'), 'clean in the working tree');
    await writeFile(path.join(dir, '.pii-allowlist'), 'a.txt:email\n'); // unstaged: must not count
    const s = sinks();
    expect(await runPiiScan(['--staged'], { ...s.deps, cwd: dir, home, git })).toBe(1);
    expect(calls).toContainEqual(['show', ':a.txt']);
    expect(calls).not.toContainEqual(['show', ':sub']); // submodule skipped
    expect(s.err.join('')).toContain('a.txt:1  email');
    expect(s.err.join('')).not.toContain('b.txt');
  });

  it('uses process streams, cwd and the real home by default', async () => {
    vi.stubEnv('JOB_APPLIER_HOME', home);
    const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(dir);
    await writeFile(path.join(dir, 'a.txt'), 'nothing here');
    expect(await runPiiScan(['a.txt'])).toBe(0);
    expect(write).toHaveBeenCalledWith(expect.stringContaining('clean'));
    cwd.mockRestore();
    const err = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    expect(await runPiiScan([])).toBe(2);
    expect(err).toHaveBeenCalled();
    vi.unstubAllEnvs();
  });

  it('loadAllowlist returns [] when absent and rethrows other errors', async () => {
    expect(await loadAllowlist(dir)).toEqual([]);
    await mkdir(path.join(dir, '.pii-allowlist'));
    await expect(loadAllowlist(dir)).rejects.toMatchObject({ code: 'EISDIR' });
  });

  it('trackedFiles, stagedFiles, repoRoot and loadStagedAllowlist work against real git', async () => {
    await sh('git', ['init', '-q'], { cwd: dir });
    await writeFile(path.join(dir, 'a b.txt'), 'x');
    await writeFile(path.join(dir, 'c.txt'), 'x');
    await sh('git', ['add', 'a b.txt'], { cwd: dir });
    expect(await stagedFiles(dir)).toEqual(['a b.txt']);
    expect(await trackedFiles(dir)).toEqual(['a b.txt']);
    await mkdir(path.join(dir, 'sub'));
    expect(await repoRoot(path.join(dir, 'sub'))).toBe(await repoRoot(dir));
    await writeFile(path.join(dir, '.pii-allowlist'), 'c.txt:email\n');
    expect(await loadStagedAllowlist(dir)).toEqual([]);
    await sh('git', ['add', '.pii-allowlist'], { cwd: dir });
    expect((await loadStagedAllowlist(dir)).map((a) => a.pattern)).toEqual(['email']);
  });
});
