import { chmod, lstat, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ensureHome } from '../../../src/home/layout.ts';
import { InsecureHomeError, assertSecureModes } from '../../../src/home/modes.ts';

let tmp: string;
let root: string;
beforeEach(async () => {
  tmp = await mkdtemp(path.join(tmpdir(), 'ja-modes-'));
  root = path.join(tmp, 'home');
  await ensureHome(root);
});
afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

async function failure(): Promise<InsecureHomeError> {
  const err = await assertSecureModes(root).then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(InsecureHomeError);
  return err as InsecureHomeError;
}

describe('assertSecureModes', () => {
  it('passes on a fresh tree', async () => {
    await expect(assertSecureModes(root)).resolves.toBeUndefined();
  });

  it('passes with 0600 and 0700 files', async () => {
    const f = path.join(root, 'applications', 'a.json');
    await writeFile(f, '{}', { mode: 0o600 });
    const x = path.join(root, 'applications', 'run.sh');
    await writeFile(x, '#!/bin/sh', { mode: 0o700 });
    await chmod(x, 0o700);
    await expect(assertSecureModes(root)).resolves.toBeUndefined();
  });

  it('rejects a 0755 directory with a chmod fix-it', async () => {
    const dir = path.join(root, 'captures');
    await chmod(dir, 0o755);
    const err = await failure();
    expect(err.message).toContain(`chmod 700 '${dir}'`);
    expect(err.offenders).toEqual([{ path: dir, kind: 'dir', mode: 0o755 }]);
  });

  it('rejects a 0644 file with a chmod 600 fix-it', async () => {
    const f = path.join(root, 'applications', 'state.json');
    await writeFile(f, '{}');
    await chmod(f, 0o644);
    const err = await failure();
    expect(err.message).toContain(`chmod 600 '${f}'`);
    expect(err.offenders[0]).toMatchObject({ path: f, kind: 'file', mode: 0o644 });
  });

  it('rejects a loose root and walks nested directories', async () => {
    const nested = path.join(root, 'browser', 'Default', 'Cache');
    await mkdir(nested, { recursive: true, mode: 0o700 });
    await chmod(nested, 0o750);
    await chmod(root, 0o755);
    const err = await failure();
    expect(err.offenders.map((o) => o.path).sort()).toEqual([nested, root].sort());
    expect(err.message).toContain(`chmod -R go-rwx '${root}/'`);
  });

  it('ignores symlinks and sockets', async () => {
    const target = path.join(tmp, 'outside.txt');
    await writeFile(target, 'x', { mode: 0o644 });
    await symlink(target, path.join(root, 'browser', 'SingletonLock'));
    const sock = path.join(root, 'browser', 's.sock');
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(sock, resolve));
    try {
      await chmod(sock, 0o666);
      await expect(assertSecureModes(root)).resolves.toBeUndefined();
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('shell-quotes paths containing a single quote', async () => {
    const dir = path.join(root, "it's");
    await mkdir(dir, { mode: 0o700 });
    await chmod(dir, 0o755);
    const err = await failure();
    expect(err.message).toContain(`chmod 700 '${root}/it'\\''s'`);
  });

  it('truncates long offender lists', async () => {
    for (let i = 0; i < 22; i++) {
      const f = path.join(root, 'debug', `f${i}.log`);
      await writeFile(f, '');
      await chmod(f, 0o644);
    }
    const err = await failure();
    expect(err.offenders).toHaveLength(22);
    expect(err.message).toContain('...and 2 more');
    expect(err.message.match(/chmod 600/g)).toHaveLength(20);
  });

  it('skips a loose file deleted between listing and lstat', async () => {
    const f = path.join(root, 'browser', 'Cookies-journal');
    await writeFile(f, '');
    await chmod(f, 0o644);
    const racingLstat = async (p: string) => {
      if (p === f) await rm(f);
      return lstat(p);
    };
    await expect(assertSecureModes(root, { lstat: racingLstat })).resolves.toBeUndefined();
  });

  it('skips a directory deleted between lstat and listing', async () => {
    const dir = path.join(root, 'browser', 'Cache');
    await mkdir(dir, { mode: 0o700 });
    await writeFile(path.join(dir, 'loose'), '', { mode: 0o644 });
    await chmod(path.join(dir, 'loose'), 0o644);
    const racingLstat = async (p: string) => {
      const st = await lstat(p);
      if (p === dir) await rm(dir, { recursive: true });
      return st;
    };
    await expect(assertSecureModes(root, { lstat: racingLstat })).resolves.toBeUndefined();
  });

  it('does not follow a directory swapped for a symlink between listing and lstat', async () => {
    const dir = path.join(root, 'browser', 'Cache');
    await mkdir(dir, { mode: 0o700 });
    const outside = path.join(tmp, 'outside');
    await mkdir(outside, { mode: 0o755 });
    await chmod(outside, 0o755);
    await writeFile(path.join(outside, 'loose'), '', { mode: 0o644 });
    const racingLstat = async (p: string) => {
      if (p === dir) {
        await rm(dir, { recursive: true });
        await symlink(outside, dir);
      }
      return lstat(p);
    };
    await expect(assertSecureModes(root, { lstat: racingLstat })).resolves.toBeUndefined();
  });

  it('reports a directory its owner cannot use instead of crashing with EACCES', async () => {
    const dir = path.join(root, 'debug');
    await writeFile(path.join(dir, 'x.log'), '', { mode: 0o600 });
    await chmod(dir, 0o000);
    try {
      const err = await failure();
      expect(err.offenders).toEqual([{ path: dir, kind: 'dir', mode: 0o000 }]);
      expect(err.message).toContain(`chmod 700 '${dir}'`);
    } finally {
      await chmod(dir, 0o700);
    }
  });

  it('reports a root its owner cannot use without walking it', async () => {
    await chmod(root, 0o300);
    try {
      const err = await failure();
      expect(err.offenders).toEqual([{ path: root, kind: 'dir', mode: 0o300 }]);
    } finally {
      await chmod(root, 0o700);
    }
  });

  it('rethrows errors other than ENOENT during the walk', async () => {
    const denied = () => Promise.reject(Object.assign(new Error('EACCES: denied'), { code: 'EACCES' }));
    await expect(assertSecureModes(root, { lstat: denied })).rejects.toThrow('EACCES');
  });

  it('rejects when the root does not exist', async () => {
    await expect(assertSecureModes(path.join(tmp, 'missing'))).rejects.toThrow(/ENOENT/);
  });
});
