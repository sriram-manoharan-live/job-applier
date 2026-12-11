import type { Page } from 'playwright';
import { describe, expect, it, vi } from 'vitest';
import { createActionGuard, GuardStop } from '../../src/browser/guard.ts';
import {
  fillCheckbox, fillCombobox, fillFile, fillLocation, fillMultiselect, fillRadio, fillSelect,
  fillSplitDate, fillText, fillTextarea, type FillContext,
} from '../../src/fill/primitives/index.ts';
import { readText } from '../../src/fill/primitives/core.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { useFixtureServer } from '../support/use-fixture-server.ts';

const server = useFixtureServer();
const { openFixture } = useFixtureBrowser(server);

const context = (timeoutMs = 3_000): FillContext =>
  ({ guard: createActionGuard({ mode: 'dry-run', logger: { warn: vi.fn() } }), step: 'form', timeoutMs });
const open = async (name = 'form') => (await openFixture(`/generic/${name}.html`)).page;
const model = (page: Page) => page.evaluate<Record<string, unknown>>('window.__fixture.model');
const clicks = (page: Page) => page.evaluate<string[]>('window.__fixture.clicks');
const filled = (key: string) => ({ key, step: 'form', status: 'filled' });
const pdf = { name: 'resume.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF\n') };

const skill = (page: Page, value: string) => ({
  key: 'skill', input: page.locator('#skill'), listbox: page.locator('#skill-listbox'),
  selected: page.locator('#skill-value'), value,
});
const source = (page: Page, value: string) => ({
  key: 'source', trigger: page.locator('#source'), input: page.locator('#source-search'),
  listbox: page.locator('#source-listbox'), selected: page.locator('#source-pill'), value,
});
const languages = (page: Page, values: string[]) => ({
  key: 'languages', input: page.locator('#languages'), listbox: page.locator('#languages-listbox'),
  chips: page.locator('#languages-chips li'), values,
});
const location = (page: Page, value: string) => ({
  key: 'location', input: page.locator('#location'), listbox: page.locator('#location-listbox'),
  latitude: page.locator('#latitude'), longitude: page.locator('#longitude'), value,
});

describe('field primitives on the generic form', () => {
  it('fills every control, reads it back and updates the framework model', async () => {
    const page = await open();
    const ctx = context();
    const results = [
      await fillText(ctx, { key: 'fullName', input: page.locator('#fullName'), value: 'Jordan Example' }),
      await fillTextarea(ctx, { key: 'summary', input: page.locator('#summary'), value: 'Builds\r\nexamples.' }),
      await fillSelect(ctx, { key: 'country', select: page.locator('#country'), value: 'USA', domain: 'country' }),
      await fillCombobox(ctx, skill(page, 'rust')),
      await fillCombobox(ctx, source(page, 'Employee referral')),
      await fillMultiselect(ctx, languages(page, ['French', 'Tamil'])),
      await fillRadio(ctx, { key: 'relocate', radios: page.locator('input[name="relocate"]'), value: true }),
      await fillCheckbox(ctx, { key: 'consent', checkbox: page.locator('#consent'), value: true }),
      await fillSplitDate(ctx, {
        key: 'startDate', month: page.locator('#startMonth'), year: page.locator('#startYear'), value: '2031-4',
      }),
    ];
    expect(results).toEqual([
      'fullName', 'summary', 'country', 'skill', 'source', 'languages', 'relocate', 'consent', 'startDate',
    ].map(filled));
    expect(await model(page)).toMatchObject({
      fullName: 'Jordan Example', summary: 'Builds\nexamples.', country: 'us', skill: 'Rust',
      source: 'Employee referral', languages: ['French', 'Tamil'], relocate: 'yes', consent: true,
      startDate: '04/2031',
    });
    expect(await clicks(page)).toEqual([]);
    // Already chosen: the prompt is not reopened, so Workday cannot toggle the pick off.
    expect(await fillCombobox(ctx, source(page, 'employee referral'))).toEqual(filled('source'));
    expect(await page.locator('#source').getAttribute('aria-expanded')).toBe('false');
  });

  it('keeps multiselect values already chosen and unchecks a checkbox', async () => {
    const page = await open();
    const ctx = context();
    await fillMultiselect(ctx, languages(page, ['Hindi']));
    expect(await fillMultiselect(ctx, languages(page, ['hindi', 'German']))).toEqual(filled('languages'));
    expect((await model(page)).languages).toEqual(['Hindi', 'German']);
    const checkbox = { key: 'consent', checkbox: page.locator('#consent') };
    await fillCheckbox(ctx, { ...checkbox, value: true });
    expect(await fillCheckbox(ctx, { ...checkbox, value: false })).toEqual(filled('consent'));
    expect((await model(page)).consent).toBe(false);
  });

  it('sets the hidden coordinates through the location autocomplete', async () => {
    const page = await open();
    expect(await fillLocation(context(), location(page, 'Shelbyville, Exampleland'))).toEqual(filled('location'));
    expect(await page.locator('#location').inputValue()).toBe('Shelbyville, Exampleland');
    expect(await page.locator('#latitude').inputValue()).toBe('11.75');
    expect(await page.locator('#longitude').inputValue()).toBe('21.5');
    // Refilling the same place searches again, and the shim resets the coordinates meanwhile.
    expect(await fillLocation(context(), location(page, 'shelbyville, exampleland'))).toEqual(filled('location'));
    expect(await page.locator('#location').inputValue()).toBe('Shelbyville, Exampleland');
    expect(await fillLocation(context(), location(page, 'Springfield, Exampleland'))).toEqual(filled('location'));
    expect(await page.locator('#latitude').inputValue()).not.toBe('11.75');
    // A separate element showing the commit lets an existing choice be left alone.
    const shown = { ...location(page, 'Springfield, Exampleland'), selected: page.locator('#location') };
    await page.locator('#location-listbox').evaluate((list) => { (list as unknown as { id: string }).id = 'gone'; });
    expect(await fillLocation(context(), shown)).toEqual(filled('location'));
  });

  it('reads back controls and text inside an iframe', async () => {
    const page = await open();
    const frame = page.frameLocator('#embed');
    const ctx = context();
    expect(await fillText(ctx, { key: 'referrer', input: frame.locator('#referrer'), value: 'Sam Example' }))
      .toEqual(filled('referrer'));
    expect(await readText(ctx, frame.locator('#referrer'))).toBe('Sam Example');
    expect(await readText(ctx, frame.locator('label'))).toBe('Referrer name');
  });

  it('attaches a synthetic PDF through the hidden input', async () => {
    const page = await open();
    const result = await fillFile(context(), {
      key: 'resume', input: page.locator('#resume'), file: pdf, confirmation: page.locator('#resume-name'),
    });
    expect(result).toEqual(filled('resume'));
    expect(server().uploads).toMatchObject([{ filename: 'resume.pdf', contentType: 'application/pdf' }]);
    expect((await model(page)).resume).toBe('resume.pdf');
    expect(await clicks(page)).toEqual([]);
  });

  it('skips unmatched choices without picking anything', async () => {
    const page = await open();
    const ctx = context(2_000);
    const skipped = (key: string, reason: string) => ({ key, step: 'form', status: 'skipped', reason });
    expect(await fillCombobox(ctx, skill(page, 'Cobol'))).toEqual(skipped('skill', 'no matching option'));
    expect(await fillCombobox(ctx, source(page, 'Billboard'))).toEqual(skipped('source', 'no matching option'));
    expect(await page.locator('#source-popup').isHidden()).toBe(true);
    expect(await fillMultiselect(ctx, languages(page, ['French', 'Latin'])))
      .toEqual(skipped('languages', '1 of 2 values: no matching option'));
    expect(await fillMultiselect(ctx, languages(page, []))).toEqual(skipped('languages', 'no values'));
    expect(await fillLocation(ctx, location(page, 'Atlantis'))).toEqual(skipped('location', 'no options'));
    expect(await fillLocation(ctx, {
      key: 'location', input: page.locator('#location'), listbox: page.locator('#location-listbox'),
      value: 'Shelbyville, Exampleland',
    })).toEqual(skipped('location', 'no commit signal'));
    expect(await fillSelect(ctx, { key: 'country', select: page.locator('#country'), value: 'France' }))
      .toEqual(skipped('country', 'no matching option'));
    expect(await fillRadio(ctx, { key: 'relocate', radios: page.locator('input[name="relocate"]'), value: 'maybe' }))
      .toEqual(skipped('relocate', 'no matching option'));
    expect(await fillSplitDate(ctx, {
      key: 'startDate', month: page.locator('#startMonth'), year: page.locator('#startYear'), value: 'soon',
    })).toEqual(skipped('startDate', 'unrecognised date'));
    expect(await fillCombobox(ctx, skill(page, 'Rust\n'))).toEqual(skipped('skill', 'value has control characters'));
    expect(await model(page)).toMatchObject({
      skill: '', source: '', languages: ['French'], location: '', country: '', relocate: '',
    });
    expect(await clicks(page)).toEqual([]);
  });

  it('never guesses between ambiguous options', async () => {
    const page = await open('rejecting');
    const ctx = context(2_000);
    const ambiguous = (key: string) =>
      ({ key, step: 'form', status: 'skipped', reason: 'ambiguous option (2 candidates)' });
    const picked: string[] = [];
    await page.exposeFunction('picked', (text: string) => picked.push(text));
    await page.evaluate(() => {
      const view = globalThis as unknown as {
        document: { addEventListener(type: string, handler: (e: { target: { textContent: string } }) => void): void };
        picked(text: string): void;
      };
      view.document.addEventListener('click', (event) => view.picked(event.target.textContent));
    });
    expect(await fillCombobox(ctx, {
      key: 'office', input: page.locator('#twins'), listbox: page.locator('#twins-list'),
      selected: page.locator('#twins'), value: 'Remote',
    })).toEqual(ambiguous('office'));
    expect(await fillSelect(ctx, { key: 'level', select: page.locator('#twin-select'), value: 'Senior' }))
      .toEqual(ambiguous('level'));
    expect(await fillRadio(ctx, { key: 'shift', radios: page.locator('input[name="shift"]'), value: 'Day' }))
      .toEqual(ambiguous('shift'));
    expect(picked).toEqual([]);
    expect(await page.locator('input[name="shift"]:checked').count()).toBe(0);
    expect(await fillSelect(ctx, { key: 'level', select: page.locator('#twin-select'), value: 'Junior' }))
      .toMatchObject({ status: 'skipped', reason: 'no matching option' });
    // An empty label attribute falls back to the option's text.
    expect(await fillSelect(ctx, { key: 'level', select: page.locator('#twin-select'), value: 'Lead' }))
      .toEqual(filled('level'));
    const bare = page.locator('input[name="bare"]');
    expect(await fillRadio(ctx, { key: 'bare', radios: bare, value: 'Alpha' })).toEqual(filled('bare'));
    expect(await fillRadio(ctx, { key: 'bare', radios: bare, value: 'beta' })).toEqual(filled('bare'));
  });

  it('handles late duplicates, aria-label names, unmounting inputs and reordered radios', async () => {
    const page = await open('rejecting');
    const ctx = context(2_000);
    const at = (id: string) => page.locator(`#${id}`);
    expect(await fillCombobox(ctx, {
      key: 'city', input: at('late'), listbox: at('late-list'), selected: at('late'), value: 'Remote',
    })).toMatchObject({ status: 'skipped', reason: 'ambiguous option (2 candidates)' });
    expect(await fillCombobox(ctx, {
      key: 'region', input: at('named'), listbox: at('named-list'), selected: at('named-value'),
      value: 'United States',
    })).toEqual(filled('region'));
    expect(await fillRadio(ctx, { key: 'swap', radios: page.locator('input[name="swap"]'), value: 'Early' }))
      .toMatchObject({ status: 'mismatch' });
    const upload = { key: 'resume', input: at('resumed'), confirmation: at('resumed-name') };
    // "old-resume.pdf" does not confirm "resume.pdf" ...
    expect(await fillFile(ctx, { ...upload, file: pdf }))
      .toMatchObject({ status: 'mismatch', reason: 'upload not confirmed' });
    // ... and a name already on show cannot confirm a new upload of it.
    expect(await fillFile(ctx, { ...upload, file: { ...pdf, name: 'old-resume.pdf' } }))
      .toMatchObject({ status: 'skipped', reason: 'file name already shown' });
  });

  it('selects by label when the options reorder before the selection', async () => {
    const page = await open();
    const ctx = context();
    const reorder: FillContext['guard'] = async (target, action) => {
      await page.locator('#country').evaluate((select) => {
        const list = select as unknown as { prepend(node: unknown): void; lastElementChild: unknown };
        list.prepend(list.lastElementChild);
      });
      return ctx.guard(target, action);
    };
    expect(await fillSelect({ ...ctx, guard: reorder }, {
      key: 'country', select: page.locator('#country'), value: 'USA', domain: 'country',
    })).toEqual(filled('country'));
    expect((await model(page)).country).toBe('us');
  });

  it('reports mismatch when a control rejects the value', async () => {
    const page = await open('rejecting');
    const ctx = context(2_000);
    const at = (id: string) => page.locator(`#${id}`);
    const results = [
      await fillText(ctx, { key: 'text', input: at('text'), value: 'Example' }),
      await fillSelect(ctx, { key: 'select', select: at('select'), value: 'Canada' }),
      await fillCombobox(ctx, {
        key: 'combo', input: at('combo'), listbox: at('combo-list'), selected: at('combo-value'), value: 'Rust',
      }),
      await fillMultiselect(ctx, {
        key: 'multi', input: at('multi'), listbox: at('multi-list'), chips: page.locator('#multi-chips li'),
        values: ['French'],
      }),
      await fillLocation(ctx, {
        key: 'place', input: at('place'), listbox: at('place-list'), latitude: at('lat'), longitude: at('long'),
        value: 'Springfield, Exampleland',
      }),
      await fillLocation(ctx, {
        key: 'stubborn', input: at('stubborn'), listbox: at('stubborn-list'), selected: at('stubborn-pick'),
        value: 'Springfield, Exampleland',
      }),
      await fillRadio(ctx, { key: 'radio', radios: at('radio'), value: 'Yes' }),
      await fillCheckbox(ctx, { key: 'checkbox', checkbox: at('checkbox'), value: true }),
      await fillSplitDate(ctx, { key: 'date', month: at('month'), year: at('year'), value: '04/2031' }),
      await fillFile(ctx, { key: 'file', input: at('file'), file: pdf }),
      await fillFile(ctx, {
        key: 'unconfirmed', input: at('unconfirmed'), file: pdf, confirmation: at('unconfirmed-name'),
      }),
    ];
    expect(results.map(({ key, status }) => [key, status])).toEqual(results.map(({ key }) => [key, 'mismatch']));
    expect(results.find(({ key }) => key === 'place')?.reason).toBe('coordinates not set');
    // Coordinates set by an earlier pick that do not change prove nothing.
    // The requested text is already in the input, beside another place's coordinates.
    await at('place').fill('Springfield, Exampleland');
    expect(await fillLocation(ctx, {
      key: 'stale', input: at('place'), listbox: at('place-list'), latitude: at('old-lat'),
      longitude: at('old-long'), value: 'Springfield, Exampleland',
    })).toMatchObject({ status: 'mismatch', reason: 'coordinates not set' });
    expect(JSON.stringify(results)).not.toMatch(/Example|Springfield|2031|resume/);
  });

  it('accepts a path with no confirmation element, and a confirmed upload that resets the input', async () => {
    const page = await open('rejecting');
    expect(await fillFile(context(), {
      key: 'file', input: page.locator('#unconfirmed'), file: 'test/fixtures/generic/rejecting.html',
    })).toEqual(filled('file'));
    // An uploader that resets the input after taking the file is confirmed by its own display.
    expect(await fillFile(context(), {
      key: 'reset', input: page.locator('#file'), file: pdf, confirmation: page.locator('#file-name'),
    })).toEqual(filled('reset'));
  });

  it('reports a missing control as mismatch but lets a dangerous refusal stop the run', async () => {
    const page = await open();
    expect(await fillCheckbox(context(2_000), { key: 'gone', checkbox: page.locator('#gone'), value: true }))
      .toEqual({ key: 'gone', step: 'form', status: 'mismatch', reason: 'action failed' });
    await expect(fillCheckbox(context(), { key: 'bad', checkbox: page.locator('#submit'), value: true }))
      .rejects.toBeInstanceOf(GuardStop);
    expect(await clicks(page)).toEqual([]);
  });
});
