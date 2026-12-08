import { chmod, mkdir, mkdtemp, rm, stat, symlink } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SUBDIRS, ensureHome, homePaths, resolveHomeRoot } from '../../../src/home/layout.ts';

let tmp: string;
beforeEach(async () => {
  tmp = await mkdtemp(path.join(tmpdir(), 'ja-layout-'));
});
afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

const mode = async (p: string) => (await stat(p)).mode & 0o777;

describe('resolveHomeRoot', () => {
  it('uses JOB_APPLIER_HOME', () => {
    expect(resolveHomeRoot({ JOB_APPLIER_HOME: '/some/where' })).toBe('/some/where');
  });

  it('resolves a relative override', () => {
    expect(resolveHomeRoot({ JOB_APPLIER_HOME: 'rel' })).toBe(path.resolve('rel'));
  });

  it('expands a leading ~ in the override instead of resolving it under cwd', () => {
    expect(resolveHomeRoot({ JOB_APPLIER_HOME: '~/ja' })).toBe(path.join(homedir(), 'ja'));
    expect(resolveHomeRoot({ JOB_APPLIER_HOME: '~' })).toBe(homedir());
    expect(resolveHomeRoot({ JOB_APPLIER_HOME: '~x' })).toBe(path.resolve('~x'));
  });

  it('falls back to ~/.job-applier when unset or empty', () => {
    const expected = path.join(homedir(), '.job-applier');
    expect(resolveHomeRoot({})).toBe(expected);
    expect(resolveHomeRoot({ JOB_APPLIER_HOME: '' })).toBe(expected);
  });

  it('reads process.env by default', () => {
    const saved = process.env['JOB_APPLIER_HOME'];
    process.env['JOB_APPLIER_HOME'] = '/from/process/env';
    try {
      expect(resolveHomeRoot()).toBe('/from/process/env');
    } finally {
      if (saved === undefined) delete process.env['JOB_APPLIER_HOME'];
      else process.env['JOB_APPLIER_HOME'] = saved;
    }
  });
});

describe('homePaths', () => {
  it('lists every subdirectory under the root', () => {
    const p = homePaths('/r');
    expect(p).toEqual({
      root: '/r',
      applications: '/r/applications',
      browser: '/r/browser',
      captures: '/r/captures',
      debug: '/r/debug',
    });
    expect(SUBDIRS).toHaveLength(4);
  });
});

describe('ensureHome', () => {
  it('creates the tree with 0700 directories', async () => {
    const root = path.join(tmp, 'home');
    const paths = await ensureHome(root);
    for (const dir of [paths.root, paths.applications, paths.browser, paths.captures, paths.debug]) {
      expect(await mode(dir)).toBe(0o700);
    }
  });

  it('stays 0700 under a permissive umask', async () => {
    const old = process.umask(0o022);
    try {
      const paths = await ensureHome(path.join(tmp, 'home'));
      expect(await mode(paths.root)).toBe(0o700);
      expect(await mode(paths.debug)).toBe(0o700);
    } finally {
      process.umask(old);
    }
  });

  it('is idempotent and does not tighten or loosen existing directories', async () => {
    const root = path.join(tmp, 'home');
    await mkdir(path.join(root, 'browser'), { recursive: true });
    await chmod(path.join(root, 'browser'), 0o755);
    await ensureHome(root);
    await ensureHome(root);
    expect(await mode(path.join(root, 'browser'))).toBe(0o755);
  });

  it('rejects a subdirectory that is a symlink', async () => {
    const root = path.join(tmp, 'home');
    const elsewhere = path.join(tmp, 'elsewhere');
    await mkdir(root, { mode: 0o700 });
    await mkdir(elsewhere, { mode: 0o700 });
    await symlink(elsewhere, path.join(root, 'browser'));
    await expect(ensureHome(root)).rejects.toThrow(
      `${path.join(root, 'browser')} must be a real directory, not a symlink`,
    );
  });

  it('accepts a root that is itself a symlink', async () => {
    const real = path.join(tmp, 'real');
    await mkdir(real, { mode: 0o700 });
    const link = path.join(tmp, 'link');
    await symlink(real, link);
    const paths = await ensureHome(link);
    expect(await mode(paths.browser)).toBe(0o700);
  });
});
