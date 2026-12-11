import type { Locator } from 'playwright';
import type { FieldStatus } from '../../types.ts';
import { normalizeQuestionKey } from '../../profile/normalize.ts';
import { matchOption, type MatchOptionSettings } from '../match/index.ts';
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
    const shown = selected ?? input;
    const readCoordinates = () => Promise.all(coordinates.map((coordinate) => coordinate.inputValue(timeoutOf(ctx))));
    const before = await readCoordinates();
    // Already committed: searching again would clear it, and a skip would leave it cleared.
    const current = await readText(ctx, shown);
    if (current && matchOption(value, [current], settings).kind === 'option' && before.every(Boolean)) {
      return verified(ctx, key, true);
    }
    // Suggestions come from a search, so an empty query lists nothing.
    const picked = await pickOption(ctx, input, listbox, value, { ...settings, browseAll: false });
    await input.blur(timeoutOf(ctx));
    if ('skip' in picked) return skipped(ctx, key, picked.skip);
    // Suggestions often split the place over spans, so compare words and ignore punctuation.
    const wanted = normalizeQuestionKey(picked.label);
    if (!await settles(ctx, async () => normalizeQuestionKey(await readText(ctx, shown)) === wanted)) {
      return verified(ctx, key, false);
    }
    // Coordinates left from an earlier pick prove nothing: they must be set and must have changed.
    return verified(ctx, key, coordinates.length === 0 || await settles(ctx, async () => {
      const after = await readCoordinates();
      return after.every(Boolean) && after.join('\n') !== before.join('\n');
    }), 'coordinates not set');
  });
}
