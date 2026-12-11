import type { Locator } from 'playwright';
import type { FieldStatus } from '../../types.ts';
import type { MatchOptionSettings } from '../match/index.ts';
import { attempt, normalize, pickOption, settles, skipped, timeoutOf, verified, type FillContext } from './core.ts';

export interface LocationField extends MatchOptionSettings {
  key: string;
  input: Locator;
  listbox: Locator;
  /** The full suggestion wording, e.g. "Springfield, Exampleland". */
  value: string;
  /** Hidden inputs the autocomplete sets when a suggestion is chosen (Greenhouse). */
  latitude?: Locator;
  longitude?: Locator;
}

export function fillLocation(
  ctx: FillContext,
  { key, input, listbox, value, latitude, longitude, ...settings }: LocationField,
): Promise<FieldStatus> {
  return attempt(ctx, key, async () => {
    // Suggestions come from a search, so an empty query lists nothing.
    const picked = await pickOption(ctx, input, listbox, value, { ...settings, browseAll: false });
    if ('skip' in picked) {
      await input.clear(timeoutOf(ctx));
      await input.blur(timeoutOf(ctx));
      return skipped(ctx, key, picked.skip);
    }
    await input.blur(timeoutOf(ctx));
    if (!await settles(ctx, async () =>
      normalize(await input.inputValue(timeoutOf(ctx))) === normalize(picked.label))) {
      return verified(ctx, key, false);
    }
    const coordinates = [latitude, longitude].filter((locator) => locator !== undefined);
    return verified(ctx, key, await settles(ctx, async () => {
      for (const coordinate of coordinates) {
        if (!await coordinate.inputValue(timeoutOf(ctx))) return false;
      }
      return true;
    }), 'coordinates not set');
  });
}
