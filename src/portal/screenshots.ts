import { constants } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import path from 'node:path';
import { SCREENSHOT_STEP } from '../browser/screenshots.ts';

/** The names `captureScreenshot` writes: `<sequence>-<step>.png`. */
const NAME = new RegExp(`^(\\d{2,3})-(${SCREENSHOT_STEP.source.slice(1, -1)})\\.png$`, 'i');

export interface Screenshot {
  n: number;
  step: string;
}

/** Whether the path is a real directory: a symlink (to anywhere) is not. */
async function realDirectory(directory: string): Promise<boolean> {
  return lstat(directory).then((stat) => stat.isDirectory(), () => false);
}

async function entries(applicationDir: string): Promise<(Screenshot & { name: string })[]> {
  const directory = path.join(applicationDir, 'screenshots');
  if (!(await realDirectory(applicationDir)) || !(await realDirectory(directory))) return [];
  const found = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const parts = NAME.exec(entry.name);
    if (entry.isFile() && parts) found.push({ n: Number(parts[1]), step: parts[2]!, name: entry.name });
  }
  return found.sort((a, b) => a.n - b.n);
}

/** The application's step screenshots, in order. */
export async function listScreenshots(applicationDir: string): Promise<Screenshot[]> {
  return (await entries(applicationDir)).map(({ n, step }) => ({ n, step }));
}

/**
 * The PNG of screenshot `n`, or undefined. The file is chosen from the directory listing, never built from the
 * request; it is opened without following a symlink and must be a regular file with one link, so neither a
 * link nor a hard link can lead outside the application's screenshot directory.
 */
export async function readScreenshot(applicationDir: string, n: number): Promise<Buffer | undefined> {
  const found = (await entries(applicationDir)).find((entry) => entry.n === n);
  if (!found) return undefined;
  const file = await open(
    path.join(applicationDir, 'screenshots', found.name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch(() => undefined);
  if (!file) return undefined;
  try {
    const stat = await file.stat();
    return stat.isFile() && stat.nlink === 1 ? await file.readFile() : undefined;
  } finally {
    await file.close();
  }
}
