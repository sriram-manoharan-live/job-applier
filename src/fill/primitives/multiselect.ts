import type { Locator } from 'playwright';
import type { FieldStatus } from '../../types.ts';
import { matchOption, type MatchOptionSettings } from '../match/index.ts';
import { attempt, normalize, pickOption, settles, skipped, timeoutOf, verified, type FillContext } from './core.ts';

export interface MultiselectField extends MatchOptionSettings {
  key: string;
  input: Locator;
  listbox: Locator;
  /** One element per chosen value; its buttons (remove controls) are ignored. */
  chips: Locator;
  values: readonly string[];
}

async function chipLabels(ctx: FillContext, chips: Locator): Promise<string[]> {
  const labels: string[] = [];
  for (let index = 0, count = await chips.count(); index < count; index += 1) {
    const chip = chips.nth(index);
    let text = await chip.textContent(timeoutOf(ctx)) as string;
    for (const control of await chip.locator('button, [role="button"]').allTextContents()) {
      text = text.replace(control, '');
    }
    labels.push(normalize(text));
  }
  return labels;
}

/** Adds each value that is not already chosen. Any value left unmatched reports `skipped`. */
export function fillMultiselect(
  ctx: FillContext,
  { key, input, listbox, chips, values, ...settings }: MultiselectField,
): Promise<FieldStatus> {
  return attempt(ctx, key, async () => {
    if (values.length === 0) return skipped(ctx, key, 'no values');
    const expected: string[] = [];
    const reasons: string[] = [];
    for (const value of values) {
      const existing = matchOption(value, await chipLabels(ctx, chips), settings);
      if (existing.kind === 'option') {
        expected.push(existing.option);
        continue;
      }
      const picked = await pickOption(ctx, input, listbox, value, settings);
      if ('skip' in picked) reasons.push(picked.skip);
      else expected.push(normalize(picked.label));
    }
    await input.clear(timeoutOf(ctx));
    await input.blur(timeoutOf(ctx));
    const kept = await settles(ctx, async () => {
      const labels = await chipLabels(ctx, chips);
      return expected.every((label) => labels.includes(label));
    });
    if (kept && reasons.length > 0) {
      return skipped(ctx, key, `${reasons.length} of ${values.length} values: ${[...new Set(reasons)].join('; ')}`);
    }
    return verified(ctx, key, kept);
  });
}
