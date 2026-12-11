import type { Locator } from 'playwright';
import type { FieldStatus } from '../../types.ts';
import { matchOption, type MatchOptionSettings } from '../match/index.ts';
import {
  attempt, normalize, pickOption, readText, settles, skipped, timeoutOf, verified, type FillContext,
} from './core.ts';

export interface ComboboxField extends MatchOptionSettings {
  key: string;
  /** The search input: the combobox itself, or the one inside a popup. */
  input: Locator;
  listbox: Locator;
  value: string;
  /** Button that opens a Workday-style prompt popup holding `input`. */
  trigger?: Locator;
  /**
   * Where the committed choice shows as the option's label: react-select's value label, a Workday
   * pill's text, or an input holding the label (not an ID or code the widget stores). Required because the search input's own text proves nothing: real
   * widgets clear it on commit, and typed text can equal a label that was never picked.
   */
  selected: Locator;
}

/** React-select style combobox, or a prompt popup when `trigger` is given. */
export function fillCombobox(
  ctx: FillContext,
  { key, input, listbox, value, trigger, selected, ...settings }: ComboboxField,
): Promise<FieldStatus> {
  return attempt(ctx, key, async () => {
    // Picking the current choice again can toggle it off (Workday), so leave a match alone.
    const current = normalize(await readText(ctx, selected));
    if (current && matchOption(value, [current], settings).kind === 'option') return verified(ctx, key, true);
    if (trigger && await trigger.getAttribute('aria-expanded', timeoutOf(ctx)) !== 'true') {
      await ctx.guard(trigger, { kind: 'click' });
    }
    const picked = await pickOption(ctx, input, listbox, value, settings);
    if ('skip' in picked) {
      if (trigger) await ctx.guard(input, { kind: 'press', key: 'Escape' });
      else await input.blur(timeoutOf(ctx));
      return skipped(ctx, key, picked.skip);
    }
    // Some widgets unmount the search input once a value is committed.
    if (!trigger && await input.count() > 0) await input.blur(timeoutOf(ctx));
    return verified(ctx, key, await settles(ctx, async () =>
      normalize(await readText(ctx, selected)) === normalize(picked.label)));
  });
}
