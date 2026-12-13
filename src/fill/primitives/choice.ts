import type { Locator } from 'playwright';
import type { FieldStatus } from '../../types.ts';
import { matchOption, type MatchOptionSettings } from '../match/index.ts';
import { labelText } from '../../browser/page-scripts/label.ts';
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

/**
 * The radio's or checkbox's accessible name (its label or aria-label), else its label's text (a
 * control the page does not render has no accessible name, but its label is what a person reads),
 * else its value.
 */
export async function choiceLabel(ctx: FillContext, radio: Locator): Promise<string> {
  const [node] = await radio.ariaSnapshotJSON({ ...timeoutOf(ctx), depth: 1 }) as { name?: string }[];
  if (node?.name) return node.name;
  return await labelText(radio, timeoutOf(ctx).timeout) || await radio.getAttribute('value', timeoutOf(ctx)) || '';
}

/**
 * What a person clicks to choose the radio: the radio, or its label when the page styles the input
 * away (visibility hidden or no size) and draws its own control.
 */
async function clickTarget(radio: Locator): Promise<Locator> {
  return await radio.isVisible() ? radio : radio.locator('xpath=ancestor::label[1]');
}

export function fillRadio(ctx: FillContext, { key, radios, value, ...settings }: RadioField): Promise<FieldStatus> {
  return attempt(ctx, key, async () => {
    await radios.first().waitFor({ state: 'attached', ...timeoutOf(ctx) });
    const labels: string[] = [];
    for (const radio of await radios.all()) labels.push(await choiceLabel(ctx, radio));
    const match = matchOption(value, labels, settings);
    if (match.kind !== 'option') return skipped(ctx, key, matchReason(match));
    const chosen = radios.nth(match.index);
    await ctx.guard(await clickTarget(chosen), { kind: 'check' });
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
