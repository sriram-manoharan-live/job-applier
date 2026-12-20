/**
 * Paylocity's own select ("pcty-input-select"): a text input over a list of `role="listitem"` rows in
 * `#<id>-dropdown-list-container`, each with its value in `title` (states are listed by their codes: "OH").
 * The pick shows in the box's single-value label. Seen on a live posting, December 2026.
 */
import type { WidgetHook } from '../kit/conservative.ts';
import { cssString, domainOf, fillTypeahead } from '../kit/typeahead.ts';
import { fillText } from '../../fill/primitives/index.ts';

export const inputSelect: WidgetHook = {
  selector: '.pcty-input-select-full-container',
  async fill(ctx, input, value, _field, key) {
    // A control without an id names no list: nothing matches and the field is left for the candidate.
    const id = String(await input.getAttribute('id'));
    const body = input.locator('xpath=ancestor::body[1]');
    const rows = body.locator(`[id=${cssString(`${id}-dropdown-list-container`)}] [role="listitem"]`);
    return await fillTypeahead(ctx, key, String(value), {
      input, rows, row: (title) => rows.and(body.locator(`[title=${cssString(title)}]`)),
      shown: body.locator(`[data-automation-id=${cssString(`${id}-input-base`)}] .input-select-input-single-value`),
      domain: domainOf(id),
    });
  },
};

/**
 * Address Line 1 is free text with an address lookup over it (`aria-autocomplete`): the line is typed as it is
 * and the suggestions are left alone, so nothing the lookup offers replaces what the profile says.
 */
export const addressLookup: WidgetHook = {
  selector: '[data-automation-id="public-site-address-address-1"]',
  fill: (ctx, input, value, _field, key) => fillText(ctx, { key, input, value: String(value) }),
};
