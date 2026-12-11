import path from 'node:path';
import type { Locator } from 'playwright';
import type { FieldStatus } from '../../types.ts';
import { attempt, readText, settles, skipped, timeoutOf, verified, type FillContext } from './core.ts';

export interface FileField {
  key: string;
  /** The `input[type=file]`, usually hidden behind a styled button. */
  input: Locator;
  /** A path, or an in-memory file. */
  file: string | { name: string; mimeType: string; buffer: Buffer };
  /** Element where the page shows the accepted file's name. */
  confirmation?: Locator;
}

/** Whether `text` shows exactly this file name, not one that merely contains it. */
function shows(text: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\p{L}\\p{N}_.-])${escaped}(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}])`, 'u').test(text);
}

/** Sets the file directly on the input, so no OS file dialog (and no click) is involved. */
export function fillFile(ctx: FillContext, { key, input, file, confirmation }: FileField): Promise<FieldStatus> {
  return attempt(ctx, key, async () => {
    const name = typeof file === 'string' ? path.basename(file) : file.name;
    // A name already on show would "confirm" an upload the page then rejects.
    if (confirmation && shows(await readText(ctx, confirmation), name)) {
      return skipped(ctx, key, 'file name already shown');
    }
    await input.setInputFiles(file, timeoutOf(ctx));
    // Uploaders (react-dropzone, Greenhouse) reset the input once they take the file, so the
    // page's own confirmation is the only signal when there is one.
    if (confirmation) {
      return verified(ctx, key, await settles(ctx, async () =>
        shows(await readText(ctx, confirmation), name)), 'upload not confirmed');
    }
    // A file input's value is "C:\\fakepath\\<name>", empty if the page cleared it.
    const attached = (await input.inputValue(timeoutOf(ctx))).split('\\').at(-1);
    return verified(ctx, key, attached === name);
  });
}
