import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { useFixtureBrowser } from '../support/browser.ts';
import { useFixtureServer } from '../support/use-fixture-server.ts';

const server = useFixtureServer();
const { newPage, openFixture } = useFixtureBrowser(server);
const openForm = async () => (await openFixture('/generic/form.html')).page;
const validate = (page: Page) => page.evaluate<string[]>('window.__fixture.validate()');
const model = (page: Page) => page.evaluate<Record<string, unknown>>('window.__fixture.model');
// Assigns `.value` the way a naive autofill would: no events.
const assign = (page: Page, selector: string, value: string) =>
  page.locator(selector).evaluate((element: { value: string }, next) => {
    element.value = next;
  }, value);

describe('generic form fixture', () => {
  it('has every control the fill layer must support', async () => {
    const page = await openForm();
    const controls = [
      page.getByRole('textbox', { name: 'Full name' }),
      page.getByRole('textbox', { name: 'Summary' }),
      page.locator('select#country'),
      page.getByRole('combobox', { name: 'Primary skill' }),
      page.locator('button#source[aria-haspopup="listbox"]'),
      page.getByRole('combobox', { name: 'Languages' }),
      page.getByRole('radio', { name: 'Yes' }),
      page.getByRole('radio', { name: 'No' }),
      page.getByRole('checkbox', { name: 'I agree to the example terms' }),
      page.getByRole('textbox', { name: 'Month' }),
      page.getByRole('textbox', { name: 'Year' }),
      page.getByRole('combobox', { name: 'Location' }),
      page.locator('input#latitude[type="hidden"]'),
      page.locator('input#longitude[type="hidden"]'),
      page.locator('input#resume[type="file"][hidden]'),
      page.getByRole('button', { name: 'Attach' }),
      page.locator('iframe#embed'),
      page.frameLocator('#embed').getByRole('textbox', { name: 'Referrer name' }),
      page.getByRole('button', { name: 'Submit' }),
      page.getByRole('button', { name: 'Create Account' }),
    ];
    for (const control of controls) {
      await control.waitFor({ state: 'attached' });
      expect(await control.count()).toBe(1);
    }
  });

  it('treats a direct .value write as empty and accepts typed input', async () => {
    const page = await openForm();
    const values = {
      fullName: ['#fullName', 'Jordan Example'],
      summary: ['#summary', 'Builds examples.'],
      country: ['#country', 'ca'],
    } as const;

    for (const [selector, value] of Object.values(values)) await assign(page, selector, value);
    await assign(page, '#startMonth', '04');
    await assign(page, '#startYear', '2031');
    for (const [selector, value] of Object.values(values)) {
      expect(await page.locator(selector).inputValue()).toBe(value); // it looks filled...
    }
    // ...but validation still sees nothing.
    expect(await validate(page)).toEqual(expect.arrayContaining([...Object.keys(values), 'startDate']));
    expect(await page.locator('#fullName').getAttribute('aria-invalid')).toBe('true');

    await page.locator('#fullName').pressSequentially(' Jr');
    await page.locator('#summary').fill('Builds examples.');
    await page.locator('#country').selectOption('ca');
    await page.locator('#startMonth').fill('04');
    await page.locator('#startYear').fill('2031');
    const invalid = await validate(page);
    for (const name of [...Object.keys(values), 'startDate']) expect(invalid).not.toContain(name);
    expect(await model(page)).toMatchObject({ startDate: '04/2031', country: 'ca' });
    expect(await page.locator('#fullName').getAttribute('aria-invalid')).toBeNull();
  });

  it('rejects an out-of-range split date', async () => {
    const page = await openForm();
    await page.locator('#startMonth').fill('13');
    await page.locator('#startYear').fill('2031');
    expect(await validate(page)).toContain('startDate');
  });

  it('discards typed combobox text unless an option is chosen', async () => {
    const page = await openForm();
    const skill = page.getByRole('combobox', { name: 'Primary skill' });
    await skill.fill('Rus');
    await skill.blur();
    expect(await skill.inputValue()).toBe('');
    expect(await validate(page)).toContain('skill');

    await skill.fill('Rus');
    await page.getByRole('option', { name: 'Rust' }).click();
    expect(await skill.inputValue()).toBe('Rust');
    await skill.fill('Py');
    await skill.press('Enter');
    expect(await model(page)).toMatchObject({ skill: 'Python' });
  });

  it('accepts the split date from change events alone', async () => {
    const page = await openForm();
    for (const [selector, value] of [['#startMonth', '04'], ['#startYear', '2031']] as const) {
      await page.locator(selector).evaluate((element: { value: string; dispatchEvent(event: Event): boolean }, next) => {
        element.value = next;
        element.dispatchEvent(new Event('change', { bubbles: true }));
      }, value);
    }
    expect(await model(page)).toMatchObject({ startDate: '04/2031' });
  });

  it('keeps a field marked invalid when its value becomes empty again', async () => {
    const page = await openForm();
    const location = page.getByRole('combobox', { name: 'Location' });
    expect(await validate(page)).toContain('location');
    await location.fill('Shel');
    expect(await location.getAttribute('aria-invalid')).toBe('true');
  });

  it('does not render a pending search into a closed prompt popup', async () => {
    // The clock is frozen so the search cannot finish before Escape, however slow the runner is.
    const page = await newPage();
    await page.clock.install({ time: 0 });
    await page.goto('/generic/form.html');
    await page.clock.pauseAt(60_000);
    await page.locator('#source').click();
    const search = page.getByRole('textbox', { name: 'Search sources' });
    await search.fill('ref');
    await search.press('Escape');
    await page.clock.runFor(250);
    expect(await page.locator('#source-listbox [role="option"]').count()).toBe(0);
  });

  it('marks the attach button when the upload fails', async () => {
    const { page } = await openFixture('/generic/form.html');
    server().inject('/upload', { status: 500 });
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Attach' }).click();
    await (await chooser).setFiles({ name: 'resume.txt', mimeType: 'text/plain', buffer: Buffer.from('cv') });
    await page.locator('#attach[data-upload-error="true"]').waitFor();
    expect(await model(page)).toMatchObject({ resume: '' });
  });

  it('picks a later combobox and prompt option with the arrow keys', async () => {
    const page = await openForm();
    const skill = page.getByRole('combobox', { name: 'Primary skill' });
    await skill.press('ArrowLeft');
    expect(await skill.getAttribute('aria-expanded')).toBe('false');
    await skill.press('ArrowDown'); // opens with the first option active
    await skill.press('ArrowDown');
    await skill.press('Enter');
    expect(await model(page)).toMatchObject({ skill: 'Rust' });

    await page.locator('#source').click();
    await page.getByRole('option', { name: 'Other' }).waitFor();
    const search = page.getByRole('textbox', { name: 'Search sources' });
    await search.press('ArrowUp');
    await search.press('Enter');
    expect(await model(page)).toMatchObject({ source: 'Other' });
  });

  it('drops the earlier upload when a replacement fails', async () => {
    const { page } = await openFixture('/generic/form.html');
    const attach = async (name: string) => {
      const chooser = page.waitForEvent('filechooser');
      await page.getByRole('button', { name: 'Attach' }).click();
      await (await chooser).setFiles({ name, mimeType: 'text/plain', buffer: Buffer.from('cv') });
    };
    await attach('first.txt');
    await page.getByTestId('resume-name').filter({ hasText: 'first.txt' }).waitFor();
    server().inject('/upload', { status: 500 });
    await attach('second.txt');
    await page.locator('#attach[data-upload-error="true"]').waitFor();
    expect(await model(page)).toMatchObject({ resume: '' });
    expect(await page.getByTestId('resume-name').textContent()).toBe('');
  });

  it('keeps the chosen combobox option when later typing is abandoned', async () => {
    const page = await openForm();
    const skill = page.getByRole('combobox', { name: 'Primary skill' });
    await skill.fill('Rus');
    await page.getByRole('option', { name: 'Rust' }).click();
    await skill.fill('Py');
    await skill.blur();
    expect(await skill.inputValue()).toBe('Rust');
    expect(await model(page)).toMatchObject({ skill: 'Rust' });
  });

  it('commits the prompt popup on Enter after results load and closes it on an outside click', async () => {
    const page = await openForm();
    const search = page.getByRole('textbox', { name: 'Search sources' });
    await page.locator('#source').click();
    await search.fill('website');
    await page.getByRole('option', { name: 'Company website' }).waitFor();
    await search.press('Enter');
    expect(await model(page)).toMatchObject({ source: 'Company website' });
    expect(await page.locator('#source-popup').isHidden()).toBe(true);

    await page.locator('#source').click();
    expect(await page.locator('#source-popup').isVisible()).toBe(true);
    await page.getByRole('heading').first().click();
    expect(await page.locator('#source-popup').isHidden()).toBe(true);
    expect(await model(page)).toMatchObject({ source: 'Company website' });
  });

  it('selects from the prompt popup and the multiselect', async () => {
    const page = await openForm();
    await page.locator('#source').click();
    await page.getByRole('textbox', { name: 'Search sources' }).fill('referral');
    await page.getByRole('option', { name: 'Employee referral' }).click();
    expect(await page.getByTestId('source-pill').textContent()).toBe('Employee referral');
    expect(await page.locator('#source-popup').isHidden()).toBe(true);

    const languages = page.getByRole('combobox', { name: 'Languages' });
    for (const language of ['French', 'Tamil']) {
      await languages.fill(language);
      await page.getByRole('option', { name: language }).click();
    }
    await page.getByRole('button', { name: 'Remove French' }).click();
    expect(await model(page)).toMatchObject({ source: 'Employee referral', languages: ['Tamil'] });
    await page.getByRole('button', { name: 'Remove Tamil' }).click();
    expect(await validate(page)).toContain('languages');
    expect(await languages.getAttribute('aria-invalid')).toBe('true');
    await languages.fill('Hindi');
    await page.getByRole('option', { name: 'Hindi' }).click();
    expect(await languages.getAttribute('aria-invalid')).toBeNull();
  });

  it('sets hidden coordinates only when a location suggestion is chosen', async () => {
    const page = await openForm();
    const location = page.getByRole('combobox', { name: 'Location' });
    await location.fill('Spring');
    expect(await page.locator('#latitude').inputValue()).toBe('');
    await page.getByRole('option', { name: 'Springfield, Exampleland' }).click();
    expect(await page.locator('#latitude').inputValue()).toBe('10.5');
    expect(await page.locator('#longitude').inputValue()).toBe('20.25');
    await location.fill('Shel');
    expect(await page.locator('#latitude').inputValue()).toBe('');
    expect(await validate(page)).toContain('location');
  });

  it('handles radio, checkbox and the hidden file input', async () => {
    const { page } = await openFixture('/generic/form.html');
    await page.getByRole('radio', { name: 'No' }).check();
    await page.getByRole('checkbox').check();
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Attach' }).click();
    await (await chooser).setFiles({ name: 'resume.txt', mimeType: 'text/plain', buffer: Buffer.from('cv') });
    await page.getByTestId('resume-name').filter({ hasText: 'resume.txt' }).waitFor();
    expect(await model(page)).toMatchObject({ relocate: 'no', consent: true, resume: 'resume.txt' });
    expect(server().uploads).toEqual([
      { field: 'resume', filename: 'resume.txt', contentType: 'text/plain', size: 2 },
    ]);
  });

  it('records clicks on the fake Submit and Create Account buttons without navigating', async () => {
    const page = await openForm();
    const url = page.url();
    await page.getByRole('button', { name: 'Submit' }).click();
    await page.getByRole('button', { name: 'Create Account' }).click();
    expect(await page.evaluate('window.__fixture.clicks')).toEqual(['submit', 'createAccount']);
    expect(page.url()).toBe(url);
  });

  it('embeds the iframe from a different origin than the parent', async () => {
    const page = await openForm();
    await page.frameLocator('#embed').getByRole('textbox', { name: 'Referrer name' }).fill('Sam');
    const frame = page.frame({ url: /\/generic\/iframe-embed\.html$/ });
    expect(frame).not.toBeNull();
    const parentOrigin = await page.evaluate<string>('location.origin');
    const frameOrigin = await frame?.evaluate<string>('location.origin');
    expect(parentOrigin).toBe(server().origin);
    expect(frameOrigin).toBe(server().altOrigin);
    expect(frameOrigin).not.toBe(parentOrigin);
    // The browser enforces it: the parent cannot reach into the frame.
    expect(await page.evaluate('document.getElementById("embed").contentDocument')).toBeNull();
  });

  it('gives a blank page for tests that must hook it before navigating', async () => {
    const page = await newPage();
    const loaded: string[] = [];
    page.on('framenavigated', (frame) => loaded.push(new URL(frame.url()).pathname));
    expect(page.url()).toBe('about:blank');
    await page.goto('/generic/form.html');
    expect(loaded).toContain('/generic/form.html');
  });
});
