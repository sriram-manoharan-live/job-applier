// [R49] The kit's typeahead select (Paylocity's state and country, Dayforce's Ant Design selects): a pick only on
// an exact match, a state typed by its code when its name finds nothing, read back from the widget's own label.
import type { Page } from 'playwright';
import { describe, expect, it, vi } from 'vitest';
import { createActionGuard } from '../../src/browser/guard.ts';
import { domainOf, fillTypeahead, typeaheadQueries, type Typeahead } from '../../src/drivers/kit/typeahead.ts';
import { useFixtureBrowser } from '../support/browser.ts';

const { openFixture } = useFixtureBrowser();

/** A list filtered by what is typed; `unmount`: the input is removed once a row is picked. */
const widget = (options: string[], { picked = '', label = true, unmount = false } = {}) => `
  <div id="box">${label ? `<span id="shown">${picked}</span>` : ''}<input id="q"></div><div id="list"></div>
  <script>
    const options = ${JSON.stringify(options)};
    const input = document.getElementById('q');
    input.addEventListener('input', () => {
      const typed = input.value.toLowerCase();
      document.getElementById('list').innerHTML = options.filter((option) => option.toLowerCase().includes(typed))
        .map((option) => '<div role="listitem" title="' + option + '">' + option + '</div>').join('');
    });
    document.getElementById('list').addEventListener('click', (event) => {
      const row = event.target.closest('[role=listitem]');
      if (document.getElementById('shown')) document.getElementById('shown').textContent = row.title;
      document.getElementById('list').innerHTML = '';
      ${unmount ? 'input.remove();' : "input.value = '';"}
    });
  </script>`;

async function open(html: string): Promise<{ page: Page; parts: Typeahead }> {
  const { page } = await openFixture('/detect/plain.html');
  await page.setContent(html);
  const rows = page.locator('#list [role="listitem"]');
  return { page, parts: { input: page.locator('#q'), rows, row: (title) => rows.and(page.locator(`[title="${title}"]`)), shown: page.locator('#shown') } };
}

const ctx = () => ({ guard: createActionGuard({ mode: 'dry-run', logger: { warn: vi.fn() } }), step: 'page', timeoutMs: 800 });

describe('[R49] typeahead select', () => {
  it('types a state by its code when its name finds nothing, and reads the pick back', async () => {
    const { page, parts } = await open(widget(['NY', 'OH', 'OK']));
    expect(await fillTypeahead(ctx(), 'state', 'Ohio', { ...parts, domain: 'state' })).toEqual({ key: 'state', step: 'page', status: 'filled' });
    expect(await page.locator('#shown').innerText()).toBe('OH');
  });

  it('leaves a pick that already matches, clicking nothing', async () => {
    const { page, parts } = await open(widget(['Canada', 'United States'], { picked: 'United States' }));
    expect(await fillTypeahead(ctx(), 'country', 'United States', { ...parts, domain: 'country' })).toMatchObject({ status: 'filled' });
    expect(await page.locator('#q').inputValue()).toBe('');
  });

  it('picks without a label shown yet, and when the widget unmounts its input on a pick', async () => {
    const { parts } = await open(widget(['Days', 'Nights'], { label: false }));
    // Nothing shows the pick: it cannot be read back.
    expect(await fillTypeahead(ctx(), 'shift', 'Days', parts)).toMatchObject({ status: 'mismatch', reason: 'read-back differs' });
    const unmounting = await open(widget(['Days', 'Nights'], { unmount: true }));
    expect(await fillTypeahead(ctx(), 'shift', 'Nights', unmounting.parts)).toMatchObject({ status: 'filled' });
  });

  it('leaves the field when no row matches, or the value would type a control key', async () => {
    const { page, parts } = await open(widget(['Days', 'Nights']));
    expect(await fillTypeahead(ctx(), 'shift', 'Weekends', parts)).toEqual({ key: 'shift', step: 'page', status: 'skipped', reason: 'no option matches' });
    expect(await page.locator('#q').inputValue()).toBe('');
    expect(await fillTypeahead(ctx(), 'shift', 'Days\nNights', parts)).toMatchObject({ status: 'skipped', reason: 'value has control characters' });
  });

  it('knows a country or a state by its words, and the other names of its class', () => {
    expect(domainOf('public-site-address-us-state')).toBe('state');
    expect(domainOf('State/Province')).toBe('state');
    expect(domainOf('Country')).toBe('country');
    expect(domainOf('Shift')).toBeUndefined();
    expect(typeaheadQueries('Ohio', 'state')).toEqual(['Ohio', 'oh']);
    expect(typeaheadQueries('Atlantis', 'state')).toEqual(['Atlantis']);
    expect(typeaheadQueries('Ohio', undefined)).toEqual(['Ohio']);
  });
});
