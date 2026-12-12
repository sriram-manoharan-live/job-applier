import type { Locator } from 'playwright';
import type { FieldStatus } from '../../types.ts';
import { matchOption, type MatchOptionSettings } from '../match/index.ts';
import { attempt, matchReason, settles, skipped, timeoutOf, verified, type FillContext } from './core.ts';

export interface RadioField extends MatchOptionSettings {
  key: string;
  /** Every radio of the group. */
  radios: Locator;
  value: string | boolean;
}

export interface CheckboxField {
  key: string;
  checkbox: Locator;
  value: boolean;
}

/** The radio's or checkbox's accessible name (its label or aria-label), else its value. */
export async function choiceLabel(ctx: FillContext, radio: Locator): Promise<string> {
  const [node] = await radio.ariaSnapshotJSON({ ...timeoutOf(ctx), depth: 1 }) as { name?: string }[];
  return node?.name || await radio.getAttribute('value', timeoutOf(ctx)) || '';
}

export function fillRadio(ctx: FillContext, { key, radios, value, ...settings }: RadioField): Promise<FieldStatus> {
  return attempt(ctx, key, async () => {
    await radios.first().waitFor({ state: 'attached', ...timeoutOf(ctx) });
    const labels: string[] = [];
    for (const radio of await radios.all()) labels.push(await choiceLabel(ctx, radio));
    const match = matchOption(value, labels, settings);
    if (match.kind !== 'option') return skipped(ctx, key, matchReason(match));
    const chosen = radios.nth(match.index);
    await ctx.guard(chosen, { kind: 'check' });
    // The label is read again so a group that reordered cannot pass with another radio checked.
    return verified(ctx, key, await settles(ctx, async () =>
      await chosen.isChecked(timeoutOf(ctx)) && await choiceLabel(ctx, chosen) === match.option));
  });
}

export function fillCheckbox(ctx: FillContext, { key, checkbox, value }: CheckboxField): Promise<FieldStatus> {
  return attempt(ctx, key, async () => {
    await ctx.guard(checkbox, { kind: 'setChecked', checked: value });
    return verified(ctx, key, await settles(ctx, async () => await checkbox.isChecked(timeoutOf(ctx)) === value));
  });
}
