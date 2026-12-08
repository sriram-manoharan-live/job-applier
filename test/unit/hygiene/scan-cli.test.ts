import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  loadAllowlist,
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

  it.each([[[]], [['--bogus']], [['--tracked', 'extra']], [['--staged', 'a']]])('prints usage for %j', async (argv) => {
    const s = sinks();
    expect(await runPiiScan(argv, { ...s.deps, cwd: dir, home })).toBe(2);
    expect(s.err.join('')).toContain('usage:');
  });

  it('--tracked scans git ls-files output', async () => {
    const calls: string[][] = [];
    const git: GitRunner = async (args) => {
      calls.push(args);
      return Buffer.from('a.txt\0gone.txt\0');
    };
    await writeFile(path.join(dir, 'a.txt'), badEmail);
    const s = sinks();
    expect(await runPiiScan(['--tracked'], { ...s.deps, cwd: dir, home, git })).toBe(1);
    expect(calls).toEqual([['ls-files', '-z']]);
    expect(s.err.join('')).toContain('a.txt:1  email');
  });

  it('--staged reads staged content from the index, not the working tree', async () => {
    const calls: string[][] = [];
    const git: GitRunner = async (args) => {
      calls.push(args);
      return args[0] === 'show' ? Buffer.from(badEmail) : Buffer.from('a.txt\0');
    };
    await writeFile(path.join(dir, 'a.txt'), 'clean in the working tree');
    const s = sinks();
    expect(await runPiiScan(['--staged'], { ...s.deps, cwd: dir, home, git })).toBe(1);
    expect(calls[1]).toEqual(['show', ':a.txt']);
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

  it('trackedFiles and stagedFiles work against real git', async () => {
    await sh('git', ['init', '-q'], { cwd: dir });
    await writeFile(path.join(dir, 'a b.txt'), 'x');
    await writeFile(path.join(dir, 'c.txt'), 'x');
    await sh('git', ['add', 'a b.txt'], { cwd: dir });
    expect(await stagedFiles(dir)).toEqual(['a b.txt']);
    expect(await trackedFiles(dir)).toEqual(['a b.txt']);
  }, 20_000); // spawns real git, which is slow under a loaded parallel run
});
