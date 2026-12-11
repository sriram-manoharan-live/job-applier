import path from 'node:path';
import type { Locator } from 'playwright';
import type { FieldStatus } from '../../types.ts';
import { attempt, settles, timeoutOf, verified, type FillContext } from './core.ts';

export interface FileField {
  key: string;
  /** The `input[type=file]`, usually hidden behind a styled button. */
  input: Locator;
  /** A path, or an in-memory file. */
  file: string | { name: string; mimeType: string; buffer: Buffer };
  /** Element where the page shows the accepted file's name. */
  confirmation?: Locator;
}

/** Sets the file directly on the input, so no OS file dialog (and no click) is involved. */
export function fillFile(ctx: FillContext, { key, input, file, confirmation }: FileField): Promise<FieldStatus> {
  return attempt(ctx, key, async () => {
    const name = typeof file === 'string' ? path.basename(file) : file.name;
    await input.setInputFiles(file, timeoutOf(ctx));
    // Uploaders (react-dropzone, Greenhouse) reset the input once they take the file, so the
    // page's own confirmation is the only signal when there is one.
    if (confirmation) {
      return verified(ctx, key, await settles(ctx, async () =>
        (await confirmation.innerText(timeoutOf(ctx))).includes(name)), 'upload not confirmed');
    }
    // A file input's value is "C:\\fakepath\\<name>", empty if the page cleared it.
    const attached = (await input.inputValue(timeoutOf(ctx))).split('\\').at(-1);
    return verified(ctx, key, attached === name);
  });
}
