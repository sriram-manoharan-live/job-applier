import type { Locator } from 'playwright';
import type { FieldStatus } from '../../types.ts';
import { matchOption, type MatchOptionSettings } from '../match/index.ts';
import { attempt, matchReason, normalize, settles, skipped, timeoutOf, verified, type FillContext } from './core.ts';

export interface SelectField extends MatchOptionSettings {
  key: string;
  select: Locator;
  value: string | boolean;
}

const optionLabel = async (ctx: FillContext, option: Locator): Promise<string> =>
  await option.getAttribute('label', timeoutOf(ctx)) ?? normalize(await option.textContent(timeoutOf(ctx)) as string);

export function fillSelect(ctx: FillContext, { key, select, value, ...settings }: SelectField): Promise<FieldStatus> {
  return attempt(ctx, key, async () => {
    await select.waitFor({ state: 'attached', ...timeoutOf(ctx) });
    const options = select.locator('option');
    const labels: string[] = [];
    for (let index = 0, count = await options.count(); index < count; index += 1) {
      const option = options.nth(index);
      // A disabled option keeps its index but is blanked, so it can never match.
      labels.push(await option.isDisabled(timeoutOf(ctx)) ? '' : await optionLabel(ctx, option));
    }
    const match = matchOption(value, labels, settings);
    if (match.kind !== 'option') return skipped(ctx, key, matchReason(match));
    await ctx.guard(select, { kind: 'selectOption', value: { index: match.index } });
    return verified(ctx, key, await settles(ctx, async () =>
      normalize(await optionLabel(ctx, select.locator('option:checked'))) === normalize(match.option)));
  });
}
