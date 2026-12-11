import type { Locator } from 'playwright';
import { matchOption, type MatchOptionSettings } from '../../fill/match/index.ts';
import { attempt, matchReason, normalize, settles, skipped, timeoutOf, verified, type FillContext } from '../../fill/primitives/core.ts';
import { fillCheckbox, fillCombobox, fillRadio, fillSplitDate } from '../../fill/primitives/index.ts';
import type { FieldStatus } from '../../types.ts';
import { byId, common, locate, type Root, type Selector } from './selectors.ts';

/** Workday's controls, on the generic primitives. A `container` is the field's `formField-*` element. */
const dateParts = { month: byId('dateSectionMonth-input'), year: byId('dateSectionYear-input') } as const;

const within = (container: Locator, { automationId }: Selector): Locator =>
  container.locator(`[data-automation-id="${automationId}"]`).first();

export interface PromptField extends MatchOptionSettings {
  key: string;
  trigger: Locator;
  /** Where the chosen item shows as a pill. */
  selected: Locator;
  value: string;
}

/** A prompt popup: a button opens a search box and results, and the choice becomes a pill. */
export function fillPrompt(ctx: FillContext, root: Root, { value, ...field }: PromptField): Promise<FieldStatus> {
  return fillCombobox(ctx, {
    ...field, value,
    input: locate(root, common.popupSearch),
    listbox: locate(root, common.popupOptions),
  });
}

export interface DropdownField extends MatchOptionSettings {
  key: string;
  /** The button showing the current choice. */
  button: Locator;
  value: string | boolean;
}

/** A button dropdown: no search, a list of options in a popup, the choice shows as the button's text. */
export function fillDropdown(
  ctx: FillContext, root: Root, { key, button, value, ...settings }: DropdownField,
): Promise<FieldStatus> {
  return attempt(ctx, key, async () => {
    const current = normalize(await button.innerText(timeoutOf(ctx)));
    if (matchOption(value, [current], settings).kind === 'option') return verified(ctx, key, true);
    if (await button.getAttribute('aria-expanded', timeoutOf(ctx)) !== 'true') {
      await ctx.guard(button, { kind: 'click' });
    }
    const listbox = locate(root, common.dropdownList);
    const options = listbox.getByRole('option');
    const close = () => ctx.guard(button, { kind: 'click' });
    if (!await settles(ctx, async () => await options.count() > 0)) {
      await close();
      return skipped(ctx, key, 'no options');
    }
    const match = matchOption(value, (await options.allInnerTexts()).map(normalize), settings);
    if (match.kind !== 'option') {
      await close();
      return skipped(ctx, key, matchReason(match));
    }
    // By name, not position: a list that changed since it was read cannot get a different pick.
    await ctx.guard(listbox.getByRole('option', { name: match.option, exact: true }), { kind: 'click' });
    return verified(ctx, key, await settles(ctx, async () =>
      normalize(await button.innerText(timeoutOf(ctx))) === normalize(match.option)));
  });
}

export interface DateField {
  key: string;
  container: Locator;
  /** `YYYY-MM`, `YYYY-MM-DD` or `MM/YYYY`. */
  value: string;
}

/** Workday's split date: month and year inputs inside the field's container. */
export const fillDate = (ctx: FillContext, { key, container, value }: DateField): Promise<FieldStatus> =>
  fillSplitDate(ctx, { key, value, month: within(container, dateParts.month), year: within(container, dateParts.year) });

export interface ChoiceField extends MatchOptionSettings {
  key: string;
  container: Locator;
  value: string | boolean;
}

/** A radio group such as Yes / No, found by role inside the container. */
export const fillChoice = (ctx: FillContext, { container, ...field }: ChoiceField): Promise<FieldStatus> =>
  fillRadio(ctx, { ...field, radios: container.getByRole('radio') });

export interface CheckField {
  key: string;
  container: Locator;
  value: boolean;
}

export const fillCheck = (ctx: FillContext, { key, container, value }: CheckField): Promise<FieldStatus> =>
  fillCheckbox(ctx, { key, value, checkbox: container.getByRole('checkbox') });
