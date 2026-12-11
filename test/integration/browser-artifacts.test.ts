import { chmod, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { launchBrowser } from '../../src/browser/launcher.ts';
import { captureScreenshot } from '../../src/browser/screenshots.ts';
import { useFixtureBrowser } from '../support/browser.ts';

const { newPage } = useFixtureBrowser();
let home: string;
beforeEach(async () => { home = await mkdtemp(path.join(tmpdir(), 'job-applier-browser-')); });
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

it('persists cookies and keeps debug artifacts off by default', async () => {
  const browser = await launchBrowser({ home, headless: true });
  try {
    await browser.context.addCookies([{ name: 'fixture', value: 'persisted', url: 'https://fixture.invalid',
      expires: Math.floor(Date.now() / 1000) + 3600 }]);
  } finally {
    await browser.close();
  }
  expect(await readdir(path.join(home, 'debug'))).toEqual([]);
  const reopened = await launchBrowser({ home, headless: true });
  try {
    expect(await reopened.context.cookies()).toMatchObject([{ name: 'fixture', value: 'persisted' }]);
  } finally {
    await reopened.close();
  }
});

it.each([[true, true], [true, false], [false, true]])('writes opt-in debug artifacts (trace %s, HAR %s)', async (trace, har) => {
  const browser = await launchBrowser({ home, headless: true, trace, har });
  try {
    const page = await browser.context.newPage();
    await page.route('https://fixture.invalid/', (route) => route.fulfill({ body: 'Fixture' }));
    await page.goto('https://fixture.invalid/');
  } finally {
    const close = browser.close();
    expect(browser.close()).toBe(close);
    await close;
  }
  const debug = path.join(home, 'debug');
  const [run] = await readdir(debug);
  const directory = path.join(debug, run!);
  const artifacts = [...(har ? ['network.har'] : []), ...(trace ? ['trace.zip'] : [])];
  expect((await readdir(directory)).sort()).toEqual(artifacts);
  expect((await stat(directory)).mode & 0o777).toBe(0o700);
  for (const artifact of artifacts) {
    const entry = await stat(path.join(directory, artifact));
    expect(entry.mode & 0o777).toBe(0o600);
    expect(entry.size).toBeGreaterThan(0);
  }
});

it('writes private numbered PNGs, including full-page screenshots', async () => {
  const page = await newPage();
  await page.setViewportSize({ width: 300, height: 200 });
  await page.setContent('<main style="height: 1000px">Fixture</main>');
  const first = await captureScreenshot(page, home, 1, 'next');
  const review = await captureScreenshot(page, home, 2, 'review', true);
  expect(first).toBe(path.join(home, 'screenshots', '01-next.png'));
  expect(review).toBe(path.join(home, 'screenshots', '02-review.png'));
  const viewport = await readFile(first);
  const fullPage = await readFile(review);
  expect(viewport.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  expect(viewport.readUInt32BE(20)).toBe(200);
  expect(fullPage.readUInt32BE(20)).toBeGreaterThan(200);
  expect((await stat(review)).mode & 0o777).toBe(0o600);
  for (const [seq, step] of [[1.5, 'step'], [-1, 'step'], [3, '../outside']] as const) {
    await expect(captureScreenshot(page, home, seq, step)).rejects.toThrow('Invalid screenshot');
  }
  const directory = path.join(home, 'screenshots');
  await rm(directory, { recursive: true });
  await symlink(home, directory);
  await expect(captureScreenshot(page, home, 3, 'step')).rejects.toThrow('private directory');
});

it('refuses unsafe application directories and checks the path again after capture', async () => {
  const page = await newPage();
  const app = path.join(home, 'application');
  const other = path.join(home, 'other');
  await mkdir(other, { mode: 0o700 });
  await symlink(other, app);
  await expect(captureScreenshot(page, app, 1, 'review')).rejects.toThrow('private directory');
  await rm(app);
  await mkdir(app, { mode: 0o700 });
  await chmod(app, 0o777);
  await expect(captureScreenshot(page, app, 1, 'review')).rejects.toThrow('private directory');
  await chmod(app, 0o700);
  vi.spyOn(page, 'screenshot').mockImplementationOnce(async () => {
    await rename(app, path.join(home, 'original'));
    await symlink(other, app);
    return Buffer.from('fixture');
  });
  await expect(captureScreenshot(page, app, 1, 'review')).rejects.toThrow('private directory');
  expect(await readdir(other)).toEqual([]);
});
