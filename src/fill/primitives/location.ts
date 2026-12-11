import type { Locator } from 'playwright';
import type { FieldStatus } from '../../types.ts';
import type { MatchOptionSettings } from '../match/index.ts';
import { attempt, pickOption, readText, settles, skipped, timeoutOf, verified, type FillContext } from './core.ts';

export interface LocationField extends MatchOptionSettings {
  key: string;
  input: Locator;
  listbox: Locator;
  /** The full suggestion wording, e.g. "Springfield, Exampleland". */
  value: string;
  /** Hidden inputs the autocomplete sets when a suggestion is chosen (Greenhouse). */
  latitude?: Locator;
  longitude?: Locator;
  /** Where the chosen place shows, when it is not the input itself. */
  selected?: Locator;
}

/** Suggestions often split the place over spans, so compare words and ignore punctuation. */
const words = (text: string): string => text.replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase();

/**
 * Needs coordinates or `selected` as proof the suggestion was committed: typed text alone
 * equals the label even when the click never registered.
 */
export function fillLocation(
  ctx: FillContext,
  { key, input, listbox, value, latitude, longitude, selected, ...settings }: LocationField,
): Promise<FieldStatus> {
  return attempt(ctx, key, async () => {
    const coordinates = [latitude, longitude].filter((locator) => locator !== undefined);
    if (!selected && coordinates.length === 0) return skipped(ctx, key, 'no commit signal');
    // Suggestions come from a search, so an empty query lists nothing.
    const picked = await pickOption(ctx, input, listbox, value, { ...settings, browseAll: false });
    if ('skip' in picked) {
      await input.clear(timeoutOf(ctx));
      await input.blur(timeoutOf(ctx));
      return skipped(ctx, key, picked.skip);
    }
    await input.blur(timeoutOf(ctx));
    const shown = selected ?? input;
    if (!await settles(ctx, async () => words(await readText(ctx, shown)) === words(picked.label))) {
      return verified(ctx, key, false);
    }
    return verified(ctx, key, await settles(ctx, async () => {
      for (const coordinate of coordinates) {
        if (!await coordinate.inputValue(timeoutOf(ctx))) return false;
      }
      return true;
    }), 'coordinates not set');
  });
}
