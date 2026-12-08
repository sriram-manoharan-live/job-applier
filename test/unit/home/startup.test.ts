import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startHome } from '../../../src/home/startup.ts';

let tmp: string;
let env: NodeJS.ProcessEnv;
let savedUmask: number;
beforeEach(async () => {
  tmp = await mkdtemp(path.join(tmpdir(), 'ja-startup-'));
  env = { JOB_APPLIER_HOME: path.join(tmp, 'home') };
  savedUmask = process.umask(0o022);
});
afterEach(async () => {
  process.umask(savedUmask);
  await rm(tmp, { recursive: true, force: true });
});

const mode = async (p: string) => (await stat(p)).mode & 0o777;

describe('startHome', () => {
  it('creates the tree, sets umask 077, and passes again on a second run', async () => {
    const paths = await startHome({ env });
    expect(process.umask(0o077)).toBe(0o077);
    expect(await mode(paths.root)).toBe(0o700);
    expect(await mode(paths.browser)).toBe(0o700);

    // Files and dirs created the plain way afterwards are private.
    const f = path.join(paths.applications, 'plain.txt');
    await writeFile(f, 'x');
    const d = path.join(paths.captures, 'plain-dir');
    await mkdir(d);
    expect(await mode(f)).toBe(0o600);
    expect(await mode(d)).toBe(0o700);

    await expect(startHome({ env })).resolves.toEqual(paths);
  });

  it('refuses a home with a loose directory and prints the fix', async () => {
    const paths = await startHome({ env });
    await chmod(paths.debug, 0o755);
    await expect(startHome({ env })).rejects.toThrow(`chmod 700 '${paths.debug}'`);
  });

  it('uses an injected umask function', async () => {
    const umask = vi.fn(() => 0);
    await startHome({ env, umask });
    expect(umask).toHaveBeenCalledWith(0o077);
  });

  it('reads process.env and the real umask by default', async () => {
    const saved = process.env['JOB_APPLIER_HOME'];
    process.env['JOB_APPLIER_HOME'] = env['JOB_APPLIER_HOME']!;
    try {
      const paths = await startHome();
      expect(paths.root).toBe(env['JOB_APPLIER_HOME']);
    } finally {
      if (saved === undefined) delete process.env['JOB_APPLIER_HOME'];
      else process.env['JOB_APPLIER_HOME'] = saved;
    }
  });
});
