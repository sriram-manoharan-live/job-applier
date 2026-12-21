import type { Locator } from 'playwright';
import type { FieldStatus } from '../../types.ts';
import { remember } from '../ledger.ts';
import { attempt, settles, timeoutOf, verified, type FillContext } from './core.ts';

export interface TextField {
  key: string;
  input: Locator;
  value: string;
}

const lineEndings = (text: string) => text.replace(/\r\n?/g, '\n');

/** Fills a text input or textarea; `fill` fires the input and change events frameworks listen for. */
export function fillText(ctx: FillContext, field: TextField): Promise<FieldStatus> {
  const { key, input, value } = field;
  return attempt(ctx, key, async () => {
    await input.fill(value, timeoutOf(ctx));
    await input.blur(timeoutOf(ctx));
    const status = verified(ctx, key, await settles(ctx, async () =>
      lineEndings(await input.inputValue(timeoutOf(ctx))) === lineEndings(value)));
    // SRI-124: kept for the read-back that catches a page (or the browser) changing it afterwards.
    if (status.status === 'filled') await remember(ctx.guard, { key, input, value, refill: () => fillText(ctx, field) });
    return status;
  });
}

export const fillTextarea = fillText;
