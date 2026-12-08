import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeFileAtomic } from '../../../src/home/atomic.ts';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ja-atomic-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const failRename = () => Promise.reject(new Error('boom before rename'));

describe('writeFileAtomic', () => {
  it('creates a 0600 file even under a permissive umask', async () => {
    const old = process.umask(0o022);
    try {
      const target = path.join(dir, 'a.json');
      await writeFileAtomic(target, '{"a":1}');
      expect(await readFile(target, 'utf8')).toBe('{"a":1}');
      expect((await stat(target)).mode & 0o777).toBe(0o600);
      expect(await readdir(dir)).toEqual(['a.json']);
    } finally {
      process.umask(old);
    }
  });

  it('replaces an existing file and tightens its mode', async () => {
    const target = path.join(dir, 'a.json');
    await writeFile(target, 'old');
    await chmod(target, 0o644);
    await writeFileAtomic(target, new Uint8Array([1, 2, 3]));
    expect([...(await readFile(target))]).toEqual([1, 2, 3]);
    expect((await stat(target)).mode & 0o777).toBe(0o600);
  });

  it('keeps the old content when interrupted before rename', async () => {
    const target = path.join(dir, 'a.json');
    await writeFile(target, 'old');
    await expect(writeFileAtomic(target, 'new', { rename: failRename })).rejects.toThrow(
      'boom before rename',
    );
    expect(await readFile(target, 'utf8')).toBe('old');
    expect(await readdir(dir)).toEqual(['a.json']);
  });

  it('leaves no target when a first write is interrupted', async () => {
    const target = path.join(dir, 'new.json');
    await expect(writeFileAtomic(target, 'x', { rename: failRename })).rejects.toThrow();
    expect(await readdir(dir)).toEqual([]);
  });

  it('cleans up when the write itself fails', async () => {
    const target = path.join(dir, 'a.json');
    await expect(writeFileAtomic(target, 42 as unknown as string)).rejects.toThrow();
    expect(await readdir(dir)).toEqual([]);
  });

  it('replaces a symlink target with a regular file, leaving the link target alone', async () => {
    const real = path.join(dir, 'real.json');
    await writeFile(real, 'real');
    const link = path.join(dir, 'link.json');
    await symlink(real, link);
    await writeFileAtomic(link, 'new');
    expect((await lstat(link)).isFile()).toBe(true);
    expect(await readFile(link, 'utf8')).toBe('new');
    expect(await readFile(real, 'utf8')).toBe('real');
  });

  it('rejects a directory target and cleans up', async () => {
    const target = path.join(dir, 'sub');
    await mkdir(target);
    await expect(writeFileAtomic(target, 'x')).rejects.toThrow();
    expect(await readdir(dir)).toEqual(['sub']);
  });

  it('resolves when the rename succeeded but the directory fsync fails', async () => {
    const target = path.join(dir, 'a.json');
    const failSync = () => Promise.reject(new Error('EINVAL: fsync on dir'));
    await expect(writeFileAtomic(target, 'new', { syncDir: failSync })).resolves.toBeUndefined();
    expect(await readFile(target, 'utf8')).toBe('new');
  });

  it('rethrows the original error when temp-file cleanup also fails', async () => {
    const target = path.join(dir, 'a.json');
    // Make the directory unwritable before failing, so rm of the temp file hits EACCES.
    const lockThenFail = async () => {
      await chmod(dir, 0o500);
      throw new Error('ENOSPC: original');
    };
    try {
      await expect(writeFileAtomic(target, 'x', { rename: lockThenFail })).rejects.toThrow(
        'ENOSPC: original',
      );
    } finally {
      await chmod(dir, 0o700);
    }
  });

  it('keeps temp names short for long target names', async () => {
    const target = path.join(dir, `${'j'.repeat(240)}.json`);
    await writeFileAtomic(target, 'x');
    expect(await readFile(target, 'utf8')).toBe('x');
  });

  it('rejects when the directory is missing', async () => {
    await expect(writeFileAtomic(path.join(dir, 'nope', 'a.json'), 'x')).rejects.toThrow(/ENOENT/);
  });
});
