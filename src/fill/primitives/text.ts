import type { Locator } from 'playwright';
import type { FieldStatus } from '../../types.ts';
import { attempt, settles, timeoutOf, verified, type FillContext } from './core.ts';

export interface TextField {
  key: string;
  input: Locator;
  value: string;
}

const lineEndings = (text: string) => text.replace(/\r\n?/g, '\n');

/** Fills a text input or textarea; `fill` fires the input and change events frameworks listen for. */
export function fillText(ctx: FillContext, { key, input, value }: TextField): Promise<FieldStatus> {
  return attempt(ctx, key, async () => {
    await input.fill(value, timeoutOf(ctx));
    await input.blur(timeoutOf(ctx));
    return verified(ctx, key, await settles(ctx, async () =>
      lineEndings(await input.inputValue(timeoutOf(ctx))) === lineEndings(value)));
  });
}

export const fillTextarea = fillText;
