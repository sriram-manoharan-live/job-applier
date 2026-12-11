import { lstat, mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { Page } from 'playwright';
import { writeFileAtomic } from '../home/atomic.ts';

export async function captureScreenshot(
  page: Page,
  applicationDir: string,
  sequence: number,
  step: string,
  fullPage = false,
): Promise<string> {
  if (!Number.isSafeInteger(sequence) || sequence < 0 || !/^[a-z\d][a-z\d_-]{0,119}$/i.test(step)) {
    throw new Error('Invalid screenshot sequence or step');
  }
  const directory = path.join(applicationDir, 'screenshots');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const stat = await lstat(directory);
  if (!stat.isDirectory() || (stat.mode & 0o777) !== 0o700) {
    throw new Error('Screenshot directory must be a private directory');
  }
  const target = path.join(directory, `${String(sequence).padStart(2, '0')}-${step}.png`);
  await writeFileAtomic(target, await page.screenshot({ type: 'png', fullPage }));
  return target;
}
