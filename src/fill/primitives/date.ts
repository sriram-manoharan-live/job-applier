import type { Locator } from 'playwright';
import type { FieldStatus } from '../../types.ts';
import { attempt, settles, skipped, timeoutOf, verified, type FillContext } from './core.ts';

export interface SplitDateField {
  key: string;
  month: Locator;
  year: Locator;
  /** `YYYY-MM`, `YYYY-MM-DD` or `MM/YYYY`. */
  value: string;
}

export function parseMonthYear(value: string): { month: string; year: string } | undefined {
  const match = /^(?:(?<y>\d{4})-(?<m>\d{1,2})(?:-\d{2})?|(?<m2>\d{1,2})\/(?<y2>\d{4}))$/.exec(value.trim());
  if (!match?.groups) return undefined;
  const { y, m, y2, m2 } = match.groups;
  const month = Number(m ?? m2);
  if (month < 1 || month > 12) return undefined;
  return { month: String(month).padStart(2, '0'), year: (y ?? y2) as string };
}

export function fillSplitDate(ctx: FillContext, { key, month, year, value }: SplitDateField): Promise<FieldStatus> {
  return attempt(ctx, key, async () => {
    const date = parseMonthYear(value);
    if (!date) return skipped(ctx, key, 'unrecognised date');
    await month.fill(date.month, timeoutOf(ctx));
    await year.fill(date.year, timeoutOf(ctx));
    await year.blur(timeoutOf(ctx));
    return verified(ctx, key, await settles(ctx, async () =>
      // Widgets may drop the leading zero ("4" for "04").
      Number(await month.inputValue(timeoutOf(ctx))) === Number(date.month) &&
      await year.inputValue(timeoutOf(ctx)) === date.year));
  });
}
