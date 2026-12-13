import { link, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listScreenshots, readScreenshot } from '../../../src/portal/screenshots.ts';

let root: string;
let app: string;
let shots: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'ja-shots-'));
  app = path.join(root, 'app');
  shots = path.join(app, 'screenshots');
  await mkdir(shots, { recursive: true, mode: 0o700 });
  await writeFile(path.join(root, 'secret.png'), 'outside');
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('listScreenshots', () => {
  it('lists the step screenshots in order and nothing else', async () => {
    await writeFile(path.join(shots, '10-review.png'), 'b');
    await writeFile(path.join(shots, '02-start.png'), 'a');
    await writeFile(path.join(shots, 'notes.txt'), 'x');
    await writeFile(path.join(shots, '03-bad name.png'), 'x');
    await mkdir(path.join(shots, '04-dir.png'));
    expect(await listScreenshots(app)).toEqual([{ n: 2, step: 'start' }, { n: 10, step: 'review' }]);
  });

  it('is empty when there is no screenshot directory', async () => {
    expect(await listScreenshots(path.join(root, 'missing'))).toEqual([]);
    await rm(shots, { recursive: true });
    expect(await listScreenshots(app)).toEqual([]);
  });

  it('refuses a screenshot directory that is a symlink', async () => {
    await rm(shots, { recursive: true });
    await mkdir(path.join(root, 'elsewhere'));
    await writeFile(path.join(root, 'elsewhere', '01-start.png'), 'x');
    await symlink(path.join(root, 'elsewhere'), shots);
    expect(await listScreenshots(app)).toEqual([]);
    expect(await readScreenshot(app, 1)).toBeUndefined();
  });

  it('refuses an application directory that is a symlink', async () => {
    const linked = path.join(root, 'linked');
    await symlink(app, linked);
    await writeFile(path.join(shots, '01-start.png'), 'x');
    expect(await listScreenshots(linked)).toEqual([]);
  });
});

describe('readScreenshot', () => {
  it('reads the screenshot with that sequence number', async () => {
    await writeFile(path.join(shots, '01-start.png'), 'png-bytes');
    expect((await readScreenshot(app, 1))?.toString()).toBe('png-bytes');
    expect(await readScreenshot(app, 2)).toBeUndefined();
  });

  it('refuses a screenshot that is a symlink out of the directory', async () => {
    await symlink(path.join(root, 'secret.png'), path.join(shots, '01-start.png'));
    expect(await readScreenshot(app, 1)).toBeUndefined();
  });

  it('reads nothing from a file it cannot open', async () => {
    await writeFile(path.join(shots, '01-start.png'), 'x', { mode: 0o000 });
    expect(await readScreenshot(app, 1)).toBeUndefined();
  });

  it('refuses a hard link to a file elsewhere', async () => {
    await link(path.join(root, 'secret.png'), path.join(shots, '01-start.png'));
    expect(await readScreenshot(app, 1)).toBeUndefined();
  });
});
