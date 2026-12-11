import type { Locator } from 'playwright';
import type { FieldStatus } from '../../types.ts';
import { matchOption, type MatchOptionSettings } from '../match/index.ts';
import { attempt, matchReason, normalize, settles, skipped, timeoutOf, verified, type FillContext } from './core.ts';

export interface SelectField extends MatchOptionSettings {
  key: string;
  select: Locator;
  value: string | boolean;
}

/** An empty label attribute falls back to the text, as the browser shows it. */
const optionLabel = (label: string | null, text: string | null): string => label || normalize(text as string);

export function fillSelect(ctx: FillContext, { key, select, value, ...settings }: SelectField): Promise<FieldStatus> {
  return attempt(ctx, key, async () => {
    await select.waitFor({ state: 'attached', ...timeoutOf(ctx) });
    // Handles, not positions: options reordered after this cannot change which one is selected.
    const options = await select.locator('option').elementHandles();
    const labels: string[] = [];
    for (const option of options) {
      // A disabled option keeps its place but is blanked, so it can never match.
      labels.push(await option.isDisabled() ? '' : optionLabel(await option.getAttribute('label'), await option.textContent()));
    }
    const match = matchOption(value, labels, settings);
    if (match.kind !== 'option') return skipped(ctx, key, matchReason(match));
    await ctx.guard(select, { kind: 'selectOption', value: options[match.index]! });
    const checked = select.locator('option:checked');
    return verified(ctx, key, await settles(ctx, async () => normalize(optionLabel(
      await checked.getAttribute('label', timeoutOf(ctx)), await checked.textContent(timeoutOf(ctx)),
    )) === normalize(match.option)));
  });
}
