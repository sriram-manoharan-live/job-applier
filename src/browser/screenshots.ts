import { lstat, mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { Page } from 'playwright';
import { writeFileAtomic } from '../home/atomic.ts';

/** A step name in a screenshot file name: `<sequence>-<step>.png`. */
export const SCREENSHOT_STEP = /^[a-z\d][a-z\d_-]{0,119}$/i;

export async function captureScreenshot(
  page: Page,
  applicationDir: string,
  sequence: number,
  step: string,
  fullPage = false,
): Promise<string> {
  if (!Number.isSafeInteger(sequence) || sequence < 0 || !SCREENSHOT_STEP.test(step)) {
    throw new Error('Invalid screenshot sequence or step');
  }
  await ensurePrivateDirectory(applicationDir);
  const directory = path.join(applicationDir, 'screenshots');
  await ensurePrivateDirectory(directory);
  const png = await page.screenshot({ type: 'png', fullPage });
  // Capture can take several seconds. Check both paths again before writing.
  await assertPrivateDirectory(applicationDir);
  await assertPrivateDirectory(directory);
  const target = path.join(directory, `${String(sequence).padStart(2, '0')}-${step}.png`);
  await writeFileAtomic(target, png);
  return target;
}

async function ensurePrivateDirectory(directory: string) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await assertPrivateDirectory(directory);
}

async function assertPrivateDirectory(directory: string) {
  const stat = await lstat(directory);
  if (!stat.isDirectory() || (stat.mode & 0o777) !== 0o700) {
    throw new Error('Screenshot directory must be a private directory');
  }
}
