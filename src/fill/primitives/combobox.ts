import type { Locator } from 'playwright';
import type { FieldStatus } from '../../types.ts';
import type { MatchOptionSettings } from '../match/index.ts';
import { attempt, normalize, pickOption, settles, skipped, timeoutOf, verified, type FillContext } from './core.ts';

export interface ComboboxField extends MatchOptionSettings {
  key: string;
  /** The search input: the combobox itself, or the one inside a popup. */
  input: Locator;
  listbox: Locator;
  value: string;
  /** Button that opens a Workday-style prompt popup holding `input`. */
  trigger?: Locator;
  /** Element showing the committed choice (a pill or value label); defaults to `input`'s value. */
  selected?: Locator;
}

/** React-select style combobox, or a prompt popup when `trigger` is given. */
export function fillCombobox(
  ctx: FillContext,
  { key, input, listbox, value, trigger, selected, ...settings }: ComboboxField,
): Promise<FieldStatus> {
  return attempt(ctx, key, async () => {
    if (trigger && await trigger.getAttribute('aria-expanded', timeoutOf(ctx)) !== 'true') {
      await ctx.guard(trigger, { kind: 'click' });
    }
    const picked = await pickOption(ctx, input, listbox, value, settings);
    if ('skip' in picked) {
      await input.clear(timeoutOf(ctx));
      if (trigger) await ctx.guard(input, { kind: 'press', key: 'Escape' });
      else await input.blur(timeoutOf(ctx));
      return skipped(ctx, key, picked.skip);
    }
    // Leaving the field discards typed text that was never committed.
    if (!trigger) await input.blur(timeoutOf(ctx));
    return verified(ctx, key, await settles(ctx, async () => normalize(selected
      ? await selected.innerText(timeoutOf(ctx))
      : await input.inputValue(timeoutOf(ctx))) === normalize(picked.label)));
  });
}
