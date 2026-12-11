import type { Locator } from 'playwright';
import { matchOption } from '../../fill/match/index.ts';
import {
  fillCheckbox, fillFile, fillLocation, fillRadio, fillSelect, fillText, type FillContext,
} from '../../fill/primitives/index.ts';
import { attempt, matchReason, settles, skipped, timeoutOf, verified } from '../../fill/primitives/core.ts';
import type { FieldStatus } from '../../types.ts';
import type { Entry, Value } from './form.ts';
import { selectors } from './selectors.ts';

const asText = (value: Value): string => Array.isArray(value) ? value.join(', ') : String(value);
const asChoice = (value: Value): string | boolean => typeof value === 'boolean' ? value : asText(value);
const asList = (value: Value): string[] => Array.isArray(value) ? value : [asText(value)];

/** Ashby's yes/no is a pair of buttons, not radios: the chosen one reads `aria-pressed="true"`. */
function fillYesNo(ctx: FillContext, key: string, node: Locator, value: string | boolean): Promise<FieldStatus> {
  return attempt(ctx, key, async () => {
    const buttons = node.locator(selectors.yesNoButton);
    const match = matchOption(value, await buttons.allInnerTexts());
    if (match.kind !== 'option') return skipped(ctx, key, matchReason(match));
    const chosen = buttons.nth(match.index);
    const pressed = async () => await chosen.getAttribute('aria-pressed', timeoutOf(ctx)) === 'true';
    // A second pass finds it chosen already; clicking again could toggle it off elsewhere.
    if (!await pressed()) await ctx.guard(chosen, { kind: 'click' });
    return verified(ctx, key, await settles(ctx, pressed));
  });
}

/** A group of checkboxes holds a list: each box is checked iff its label is in the answer. */
function fillCheckboxGroup(ctx: FillContext, key: string, node: Locator, values: string[]): Promise<FieldStatus> {
  return attempt(ctx, key, async () => {
    const labels = await node.locator(selectors.groupOption).allInnerTexts();
    const chosen = new Set<number>();
    for (const value of values) {
      const match = matchOption(value, labels);
      if (match.kind !== 'option') return skipped(ctx, key, matchReason(match));
      chosen.add(match.index);
    }
    const boxes = node.getByRole('checkbox');
    const statuses: FieldStatus[] = [];
    for (let index = 0; index < labels.length; index++) {
      statuses.push(await fillCheckbox(ctx, { key, checkbox: boxes.nth(index), value: chosen.has(index) }));
    }
    return statuses.find((status) => status.status !== 'filled') ?? verified(ctx, key, true);
  });
}

/** Fills one question from its answer. The result carries the page's label, never the value. */
export async function fillEntry(ctx: FillContext, node: Locator, entry: Entry): Promise<FieldStatus> {
  const { key, value } = entry;
  const step = { ...ctx, step: entry.step };
  const status = await (async (): Promise<FieldStatus> => {
    if (value === undefined) return skipped(step, key, 'no answer');
    switch (entry.kind) {
      case 'file':
        return fillFile(step, {
          key, input: node.locator('input[type="file"]'), file: asText(value),
          confirmation: node.locator(selectors.fileName),
        });
      case 'location':
        return fillLocation(step, {
          key, input: node.getByRole('combobox'), listbox: node.getByRole('listbox'),
          selected: node.locator(selectors.locationValue), value: asText(value),
        });
      case 'yesno':
        return fillYesNo(step, key, node, asChoice(value));
      case 'radio':
        return fillRadio(step, { key, radios: node.getByRole('radio'), value: asChoice(value) });
      case 'checkbox':
        return fillCheckboxGroup(step, key, node, asList(value));
      case 'select':
        return fillSelect(step, { key, select: node.locator('select'), value: asChoice(value) });
      default:
        return fillText(step, { key, input: node.locator('input, textarea').first(), value: asText(value) });
    }
  })();
  return { ...status, label: entry.label };
}
