import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isTestOwned, TEST_OWNED_DIR } from '../../../src/profile/owned.ts';
import { fileSource, roleSource } from '../../../src/profile/source.ts';

let home: string;
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'ja-owned-'));
  await mkdir(path.join(home, TEST_OWNED_DIR));
});
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

const file = async (...parts: string[]) => {
  const target = path.join(home, ...parts);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, '{}');
  return target;
};

describe('isTestOwned (R33)', () => {
  it('is the test identity when the profile says so, wherever it is kept', async () => {
    expect(await isTestOwned({ testOwned: true }, fileSource(await file('elsewhere.json')), home)).toBe(true);
    expect(await isTestOwned({ testOwned: true }, roleSource(home, 'swe'), home)).toBe(true);
    expect(await isTestOwned({ testOwned: true }, undefined, home)).toBe(true);
  });

  it('is the test identity when the file lives in <home>/test-owned/, with or without the flag', async () => {
    const source = fileSource(await file(TEST_OWNED_DIR, 'profile.json'));
    expect(await isTestOwned({}, source, home)).toBe(true);
    expect(await isTestOwned({ testOwned: false }, source, home)).toBe(true);
    expect(await isTestOwned({}, fileSource(await file(TEST_OWNED_DIR, 'deep', 'p.json')), home)).toBe(true);
  });

  it('follows symlinks both ways and ignores look-alike paths', async () => {
    const outside = await file('outside', 'profile.json');
    await symlink(outside, path.join(home, TEST_OWNED_DIR, 'link.json'));
    expect(await isTestOwned({}, fileSource(path.join(home, TEST_OWNED_DIR, 'link.json')), home)).toBe(false);

    const inside = await file(TEST_OWNED_DIR, 'real.json');
    await symlink(inside, path.join(home, 'alias.json'));
    expect(await isTestOwned({}, fileSource(path.join(home, 'alias.json')), home)).toBe(true);

    expect(await isTestOwned({}, fileSource(await file(`${TEST_OWNED_DIR}-not`, 'p.json')), home)).toBe(false);
    expect(await isTestOwned({}, fileSource(path.join(home, TEST_OWNED_DIR, '..', 'profile.json')), home)).toBe(false);
  });

  it('is an ordinary profile otherwise, and a role profile without the flag', async () => {
    expect(await isTestOwned({}, fileSource(await file('profile.json')), home)).toBe(false);
    expect(await isTestOwned({}, roleSource(home, 'swe'), home)).toBe(false);
    expect(await isTestOwned({}, undefined, home)).toBe(false);
  });

  it('judges a file that does not exist by its path', async () => {
    expect(await isTestOwned({}, fileSource(path.join(home, TEST_OWNED_DIR, 'missing.json')), home)).toBe(true);
    expect(await isTestOwned({}, fileSource(path.join(home, 'missing.json')), home)).toBe(false);
    // Not even the folder is there: the written path decides.
    expect(await isTestOwned({}, fileSource(path.join(home, TEST_OWNED_DIR, 'no', 'such', 'p.json')), home)).toBe(true);
    expect(await isTestOwned({}, fileSource(path.join(home, 'no', 'such', 'p.json')), home)).toBe(false);
  });

  it('is not the test identity for the directory itself', async () => {
    expect(await isTestOwned({}, fileSource(path.join(home, TEST_OWNED_DIR)), home)).toBe(false);
  });
});
