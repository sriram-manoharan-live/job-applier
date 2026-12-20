/**
 * A select drawn as a search input over a list of rows (Paylocity's "pcty-input-select", Ant Design's select
 * on Dayforce): the input filters the rows by what is typed. The value is typed, then, for a country or a
 * state, each other name of its class (a state's code: "OH"), until a row matches exactly; that row is
 * clicked through the guard and the pick read back from the label the widget shows.
 */
import type { Locator } from 'playwright';
import { defaultTables, matchOption, type OptionDomain } from '../../fill/match/index.ts';
import { optionKey } from '../../fill/match/tables.ts';
import { attempt, normalize, settles, skipped, timeoutOf, verified, type FillContext } from '../../fill/primitives/core.ts';
import type { FieldStatus } from '../../types.ts';
import { rowTitles } from './page-scripts/rows.ts';

export interface Typeahead {
  input: Locator;
  /** The rows the list shows now. */
  rows: Locator;
  /** The row whose value is `title`. */
  row(title: string): Locator;
  /** Where the widget shows its pick. */
  shown: Locator;
  domain?: OptionDomain;
}

/** A country's or state's other names, from the option classes (lower case: the lists filter without case). */
export function typeaheadQueries(value: string, domain: OptionDomain | undefined): string[] {
  const key = optionKey(value);
  const own = domain ? defaultTables.optionClasses.find((entry) => entry.kind === domain && entry.members.has(key)) : undefined;
  return [value, ...[...own?.members ?? []].filter((member) => member !== key)];
}

/** A country or a state by the words in a control's id or label. */
export const domainOf = (text: string): OptionDomain | undefined =>
  /state|province/i.test(text) ? 'state' : /country/i.test(text) ? 'country' : undefined;

export function fillTypeahead(ctx: FillContext, key: string, value: string, { input, rows, row, shown, domain }: Typeahead): Promise<FieldStatus> {
  return attempt(ctx, key, async () => {
    const current = await shown.count() > 0 ? normalize(await shown.innerText(timeoutOf(ctx))) : '';
    if (current && matchOption(value, [current], { domain }).kind === 'option') return verified(ctx, key, true);
    // Typed Enter or Tab would leave the field or send the form, bypassing the guard.
    if (/[\r\n\t]/.test(value)) return skipped(ctx, key, 'value has control characters');
    for (const query of typeaheadQueries(value, domain)) {
      // Typing opens the list; the box around the input is not itself a control the guard can click.
      await input.focus(timeoutOf(ctx));
      await input.fill('', timeoutOf(ctx));
      await input.pressSequentially(query, timeoutOf(ctx));
      await settles(ctx, async () => await rows.count() > 0);
      const match = matchOption(value, await rowTitles(rows), { domain });
      if (match.kind !== 'option') continue;
      await ctx.guard(row(match.option), { kind: 'click' });
      // Some widgets commit the pick only once the input loses focus (Paylocity's does); some unmount it on a pick.
      if (await input.count() > 0) await input.blur(timeoutOf(ctx));
      return verified(ctx, key, await settles(ctx, async () => normalize(await shown.innerText()) === normalize(match.option)));
    }
    await input.fill('', timeoutOf(ctx));
    return skipped(ctx, key, 'no option matches');
  });
}

/** A CSS attribute value, quoted. */
export const cssString = (text: string): string => `"${text.replace(/["\\]/g, '\\$&')}"`;
