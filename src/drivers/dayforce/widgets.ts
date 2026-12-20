/**
 * Dayforce's selects are Ant Design's: a search input (`role="combobox"`, `aria-controls="<id>_list"`) inside
 * `.ant-select`, whose open dropdown lists `.ant-select-item-option` rows, each with its value in `title`; the
 * pick shows in `.ant-select-selection-item`. Dates and phone dialing codes stay the candidate's.
 */
import type { WidgetHook } from '../kit/conservative.ts';
import { cssString, domainOf, fillTypeahead } from '../kit/typeahead.ts';

const rowsSelector = '.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option';

export const antSelect: WidgetHook = {
  selector: '.ant-select:not(.ant-select-multiple):not(.ant-picker)',
  async fill(ctx, input, value, field, key) {
    const body = input.locator('xpath=ancestor::body[1]');
    const box = input.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " ant-select ")][1]');
    const rows = body.locator(rowsSelector);
    return await fillTypeahead(ctx, key, String(value), {
      input, rows, row: (title) => body.locator(`${rowsSelector}[title=${cssString(title)}]`),
      shown: box.locator('.ant-select-selection-item'),
      domain: domainOf(field.label),
    });
  },
};
