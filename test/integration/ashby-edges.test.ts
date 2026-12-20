import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Frame, Page } from 'playwright';
import { createActionGuard } from '../../src/browser/guard.ts';
import { createAshbyDriver } from '../../src/drivers/ashby/index.ts';
import { fillEntry } from '../../src/drivers/ashby/fields.ts';
import { pendingQuestions, scan } from '../../src/drivers/ashby/form.ts';
import { ProfileSchema } from '../../src/profile/schema.ts';
import type { StepResult } from '../../src/types.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { useFixtureServer } from '../support/use-fixture-server.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';

const server = useFixtureServer();
const { newPage } = useFixtureBrowser(server);

/** Any real, readable file: an upload path must exist to be offered. */
const realFile = new URL('../fixtures/ashby/application.html', import.meta.url).pathname;
const otherFile = new URL('../fixtures/ashby/shims/data.js', import.meta.url).pathname;

const profile = (extra: Record<string, unknown> = {}) => ProfileSchema.parse(syntheticProfile(extra));
const guard = createActionGuard({ mode: 'dry-run', logger: { warn: () => undefined } });

const entry = (title: string, control: string, required = false) =>
  `<div class="ashby-application-form-field-entry"><div class="ashby-application-form-question-title${required ? ' _required' : ''}">${title}</div>${control}</div>`;

async function pageWith(html: string): Promise<Page> {
  const page = await newPage();
  await page.setContent(`<div class="ashby-application-form-container">${html}</div>`);
  return page;
}

const context = (page: Page, extra: Record<string, unknown> = {}) => ({
  page, guard, target: { ats: 'ashby' as const, jobId: 'j', applyUrl: page.url() },
  mode: 'dry-run' as const, appId: 'app', profile: profile(extra),
});

async function run(driver: ReturnType<typeof createAshbyDriver>, page: Page, extra: Record<string, unknown> = {}, frame?: Frame) {
  const results: StepResult[] = [];
  for await (const result of driver.steps({ ...context(page, extra), ...(frame && { frame }) })) results.push(result);
  return results;
}

describe('reading the rendered form', () => {
  it('maps each control kind and each answer source, asking only for required unknowns', async () => {
    const page = await pageWith([
      entry('Full name', '<input>', true),
      entry('Misc', '', true),
      '<div class="ashby-application-form-field-entry">A note between questions, with no title.</div>',
      entry('Team size', '<label><input type="radio" name="t"> Small</label><label><input type="radio" name="t"> Large</label>', true),
      entry('Resume', '<input type="file">'),
      entry('Phone', '<input>'),
      entry('Gender', '<select><option value="">Select…</option><option>Male</option></select>'),
      entry('Cover letter', '<textarea></textarea>'),
      entry('Open to travel', '<div class="ashby-application-form-boolean"><button>Yes</button><button>No</button></div>', true),
      entry('Tools', '<label><input type="checkbox"> Vim</label>', true),
      entry('Where are you based', '<input role="combobox">', true),
      entry('Anything else', '<input>', false),
    ].join(''));
    const entries = await scan(page, profile({ answers: { resume: realFile } }));
    expect(entries.map(({ key, kind, required, options, step, value }) => ({ key, kind, required, options, step, value }))).toEqual([
      { key: 'full name', kind: 'text', required: true, options: [], step: 'application', value: 'Taylor Example' },
      { key: 'misc', kind: 'text', required: true, options: [], step: 'application', value: undefined },
      { key: 'team size', kind: 'radio', required: true, options: ['Small', 'Large'], step: 'application', value: undefined },
      { key: 'resume', kind: 'file', required: false, options: [], step: 'resume', value: realFile },
      { key: 'phone', kind: 'text', required: false, options: [], step: 'application', value: '+1 555-0142' },
      { key: 'gender', kind: 'select', required: false, options: ['Male'], step: 'voluntary', value: 'Decline' },
      { key: 'cover letter', kind: 'textarea', required: false, options: [], step: 'application', value: undefined },
      { key: 'open to travel', kind: 'yesno', required: true, options: ['Yes', 'No'], step: 'application', value: undefined },
      { key: 'tools', kind: 'checkbox', required: true, options: ['Vim'], step: 'application', value: undefined },
      { key: 'where are you based', kind: 'location', required: true, options: [], step: 'application', value: undefined },
      { key: 'anything else', kind: 'text', required: false, options: [], step: 'application', value: undefined },
    ]);
    expect(pendingQuestions(entries)).toEqual([
      { key: 'misc', label: 'Misc', type: 'text', required: true },
      { key: 'team size', label: 'Team size', type: 'radio', required: true, options: ['Small', 'Large'] },
      { key: 'open to travel', label: 'Open to travel', type: 'radio', required: true, options: ['Yes', 'No'] },
      { key: 'tools', label: 'Tools', type: 'multiselect', required: true, options: ['Vim'] },
      { key: 'where are you based', label: 'Where are you based', type: 'text', required: true },
    ]);
  });

  it('takes the resume from the profile before a saved answer, and knows Ashby label variants', async () => {
    const page = await pageWith(entry('Resume', '<input type="file">') + entry('Website / Portfolio', '<input>'));
    const entries = await scan(page, profile({ resume: realFile, answers: { resume: otherFile }, links: { website: 'https://zebulon.example' } }));
    expect(entries.map((found) => found.value)).toEqual([realFile, 'https://zebulon.example']);
  });

  it('accepts a required choice that names an option, including a lone consent box and a box list', async () => {
    const page = await pageWith(
      entry('I acknowledge the privacy notice', '<label><input type="checkbox"> I agree</label>', true)
      + entry('Languages', '<label><input type="checkbox"> Python</label><label><input type="checkbox"> Go</label>', true),
    );
    const found = await scan(page, profile({ answers: { 'i acknowledge the privacy notice': true, languages: ['Go'] } }));
    expect(found.map((one) => one.value)).toEqual([true, ['Go']]);
    expect(pendingQuestions(found)).toEqual([]);
  });

  it('does not take false for a required consent box, nor a directory for a file, and falls back to a saved answer', async () => {
    const page = await pageWith(
      entry('I acknowledge the privacy notice', '<label><input type="checkbox"> I agree</label>', true)
      + entry('Team size', '<label><input type="radio" name="t"> Small</label><label><input type="radio" name="t"> Large</label>', true)
      + entry('Portfolio', '<input type="file">'),
    );
    const found = await scan(page, profile({ answers: {
      'i acknowledge the privacy notice': false, 'team size': 'Large', portfolio: path.dirname(realFile),
    } }));
    expect(found.map((one) => one.value)).toEqual([undefined, 'Large', undefined]);
    // A mapped value that fits nothing gives way to a valid saved answer under the question's key.
    const mapped = await pageWith(entry('Gender', '<select><option value="">Select…</option><option>Male</option><option>Female</option></select>', true));
    expect((await scan(mapped, profile({ answers: { gender: 'Female' } })))[0]!.value).toBe('Female');
    expect((await scan(mapped, profile({ answers: { gender: 'Other' } })))[0]!.value).toBeUndefined();
  });

  it('offers no file that is not a readable absolute path', async () => {
    const page = await pageWith(entry('Resume', '<input type="file">') + entry('Cover Letter', '<input type="file">') + entry('Portfolio', '<input type="file">'));
    const values = async (extra: Record<string, unknown>) => (await scan(page, profile(extra))).map((found) => found.value);
    expect(await values({ resume: '/no/such/resume.pdf', answers: { 'cover letter': 'resume.pdf', portfolio: ['a', 'b'] } }))
      .toEqual([undefined, undefined, undefined]);
    expect(await values({ answers: { 'cover letter': otherFile } })).toEqual([undefined, otherFile, undefined]);
  });

  it('uploads the resolved resume only to a resume question, and other files only from their own answer', async () => {
    const page = await pageWith(entry('Resume/CV', '<input type="file">', true) + entry('Cover Letter', '<input type="file">')
      + entry('Portfolio PDF', '<input type="file">'));
    const loaded = { ...profile({ resume: 'a.pdf', answers: { 'portfolio pdf': otherFile } }), resumePath: realFile };
    expect((await scan(page, loaded)).map((found) => found.value)).toEqual([realFile, undefined, otherFile]);
    // With no resume in the profile, the answer given under the question's own key is found.
    expect((await scan(page, profile({ answers: { 'resume cv': realFile } }))).map((found) => found.value))
      .toEqual([realFile, undefined, undefined]);
  });
});

describe('filling the awkward questions', () => {
  async function fill(html: string, extra: Record<string, unknown>) {
    const page = await pageWith(html);
    const entries = await scan(page, profile(extra));
    const nodes = page.locator('.ashby-application-form-field-entry');
    const statuses = [];
    for (const found of entries) {
      statuses.push(await fillEntry({ guard, step: 'application', timeoutMs: 1_500 }, nodes.nth(found.index), found));
    }
    return { page, statuses };
  }
  const pressing = '<script>for (const b of document.querySelectorAll("button")) b.addEventListener("click", () => {' +
    'window.clicks = (window.clicks ?? 0) + 1; for (const o of b.parentElement.children) o.setAttribute("aria-pressed", String(o === b)); });</script>';
  const yesNo = (title: string) => entry(title, '<div class="ashby-application-form-boolean"><button aria-pressed="false">Yes</button><button aria-pressed="false">No</button></div>');

  it('skips a question with no answer, and never joins a list into a wrong control', async () => {
    const { page, statuses } = await fill(entry('Anything else', '<input>') + entry('Hobbies', '<input>'),
      { answers: { hobbies: ['chess', 'go'] } });
    expect(statuses).toEqual([
      { key: 'anything else', step: 'application', status: 'skipped', reason: 'no answer', label: 'Anything else', required: false },
      { key: 'hobbies', step: 'application', status: 'filled', label: 'Hobbies', required: false },
    ]);
    expect(await page.locator('input').nth(1).inputValue()).toBe('chess, go');
  });

  it('presses yes/no once, leaves a chosen one alone, and skips an answer that is neither', async () => {
    const { page, statuses } = await fill(yesNo('Open to travel') + yesNo('Night shifts') + pressing,
      { answers: { 'open to travel': 'yes', 'night shifts': 'Maybe' } });
    expect(statuses.map(({ status, reason }) => ({ status, reason }))).toEqual([
      { status: 'filled' }, { status: 'skipped', reason: 'no matching option' },
    ]);
    // A second pass finds it chosen already: no second click.
    const again = await page.locator('.ashby-application-form-field-entry').first();
    await fillEntry({ guard, step: 'application', timeoutMs: 1_500 }, again,
      (await scan(page, profile({ answers: { 'open to travel': 'yes' } })))[0]!);
    expect(await page.evaluate('window.clicks')).toBe(1);
  });

  it('checks the listed boxes, takes a single answer as a list, and reports what it cannot do', async () => {
    const boxes = (names: string[], extra = '') => names.map((name) => `<label><input type="checkbox" ${extra}> ${name}</label>`).join('');
    const { page, statuses } = await fill(
      entry('Tools', boxes(['Vim', 'Emacs'])) + entry('Editors', boxes(['Vim'])) + entry('Shells', boxes(['Zsh'], 'onchange="this.checked = false"')),
      { answers: { tools: 'Emacs', editors: ['COBOL'], shells: ['Zsh'] } },
    );
    expect(statuses.map(({ status, reason }) => ({ status, reason }))).toEqual([
      { status: 'filled', reason: undefined }, { status: 'skipped', reason: 'no matching option' }, { status: 'mismatch', reason: 'action failed' },
    ]);
    expect(await page.getByRole('checkbox').evaluateAll((all) => all.map((box) => (box as unknown as { checked: boolean }).checked)))
      .toEqual([false, true, false, false]);
  });

  it('pairs each box with its own label, and sets a lone consent box from a yes/no answer', async () => {
    const { page, statuses } = await fill(
      entry('Languages', '<input type="checkbox" class="all"><label><input type="checkbox"> Python</label>'
        + '<label><input type="checkbox"> Other <input type="text"></label>')
      + entry('I acknowledge the privacy notice', '<label><input type="checkbox"> I agree</label>'),
      { answers: { languages: ['Python'], 'i acknowledge the privacy notice': true } },
    );
    expect(statuses.map(({ status }) => status)).toEqual(['filled', 'filled']);
    expect(await page.getByRole('checkbox').evaluateAll((all) => all.map((box) => (box as unknown as { checked: boolean }).checked)))
      .toEqual([false, true, false, true]);
  });
});

describe('the driver on a page that misbehaves', () => {
  it('fails clearly when the form never renders', async () => {
    const page = await newPage();
    await page.setContent('<div id="root"></div>');
    await expect(run(createAshbyDriver({ renderTimeoutMs: 300 }), page)).rejects.toThrow(/Timeout 300ms/);
  });

  const resumeFile = realFile;
  const answered = { resume: resumeFile, answers: { 'why do you want to work here': 'Because.' } };
  /** A resume question whose upload shows the file name, and runs `then` (page script) afterwards. */
  const upload = (then = '') => entry('Resume', '<input type="file" onchange="this.nextElementSibling.textContent = this.files[0].name; '
    + then + '"><span class="ashby-application-form-file-name"></span>');

  it('fails, to be run again, when the resume parser is still busy after the timeout', async () => {
    const page = await newPage();
    await page.goto(`${server().origin}/ashby/application.html?parse=hang`);
    await expect(run(createAshbyDriver({ parseTimeoutMs: 500 }), page, answered)).rejects.toThrow(/still running/);
    expect(await page.evaluate('window.__fixture.parseApplied')).toBe(false);
  });

  it('carries on when no parse marker ever appears after the upload', async () => {
    const page = await pageWith(upload() + entry('Phone', '<input>'));
    const results = await run(createAshbyDriver({ parseStartTimeoutMs: 200, settleMs: 50 }), page, { resume: resumeFile });
    expect(results[0]).toMatchObject({ fields: [{ key: 'resume', status: 'filled' }] });
    expect(results[1]).toMatchObject({ fields: [{ key: 'phone', status: 'filled' }] });
    expect(results.at(-1)).toEqual({ kind: 'review', step: 'review' });
  });

  it('asks for a required question the parse adds to the form', async () => {
    const added = entry('Visa sponsorship details', '<input>', true).replaceAll('"', '&quot;');
    const page = await pageWith(upload(`this.closest('.ashby-application-form-container').insertAdjacentHTML('beforeend', '${added}')`));
    const results = await run(createAshbyDriver({ parseStartTimeoutMs: 200 }), page, { resume: resumeFile });
    expect(results.map((result) => result.kind)).toEqual(['filled', 'needs-input']);
    expect(results[1]).toMatchObject({ questions: [{ key: 'visa sponsorship details', required: true }] });
  });

  it('fills again what the page rewrites, and reports a mismatch when it never stops', async () => {
    const page = await pageWith(
      entry('Phone', '<input oninput="if (!this.dataset.done) { this.dataset.done = 1; setTimeout(() => { this.value = \'0\'; }, 1000); }">')
      + entry('Fax', '<input oninput="setTimeout(() => { this.value = \'0\'; }, 1000)">'),
    );
    const results = await run(createAshbyDriver({ settleMs: 1500, refills: 1 }), page, { answers: { fax: '+1 555-0100' } });
    expect(results[1]).toMatchObject({ fields: [
      { key: 'phone', status: 'filled' },
      { key: 'fax', status: 'mismatch', reason: 'the page keeps changing it' },
    ] });
    expect(await page.locator('input').first().inputValue()).toBe('+1 555-0142');
  });

  /** "Play chess?" reveals a required "Which opening?" right after it, shifting the questions below. */
  const conditional = () => pageWith(
    entry('Do you play chess', '<div class="ashby-application-form-boolean"><button aria-pressed="false">Yes</button>'
      + '<button aria-pressed="false">No</button></div>')
    + entry('Phone', '<input>')
    + `<script>document.querySelector('button').addEventListener('click', (event) => {
        event.target.setAttribute('aria-pressed', 'true');
        event.target.closest('.ashby-application-form-field-entry').insertAdjacentHTML('afterend', '${entry('Which opening', '<input>', true)}');
      });</script>`,
  );

  it('fills a follow-up question an answer reveals, and the ones it shifts', async () => {
    const page = await conditional();
    const results = await run(createAshbyDriver({ settleMs: 50 }), page, { answers: { 'do you play chess': 'Yes', 'which opening': 'Sicilian' } });
    expect(results[1]).toMatchObject({ step: 'application', fields: [
      { key: 'do you play chess', status: 'filled' }, { key: 'which opening', status: 'filled' }, { key: 'phone', status: 'filled' },
    ] });
    expect(await page.locator('input').evaluateAll((all) => all.map((input) => (input as unknown as { value: string }).value)))
      .toEqual(['Sicilian', '+1 555-0142']);
    expect(results.at(-1)).toEqual({ kind: 'review', step: 'review' });
  });

  it('asks for a required follow-up question an answer reveals', async () => {
    const page = await conditional();
    const results = await run(createAshbyDriver({ settleMs: 50 }), page, { answers: { 'do you play chess': 'Yes' } });
    expect(results.map((result) => result.kind)).toEqual(['filled', 'needs-input']);
    expect(results[1]).toMatchObject({ questions: [{ key: 'which opening', required: true }] });
    // The revealed question took the place of Phone: the phone number was never typed into it.
    expect(await page.locator('input').evaluateAll((all) => all.map((input) => (input as unknown as { value: string }).value)))
      .toEqual(['', '']);
  });

  it('carries on when the page removes a question it has filled', async () => {
    const page = await pageWith(entry('Email', '<input>')
      + entry('Phone', '<input oninput="setTimeout(() => this.closest(\'.ashby-application-form-field-entry\').remove(), 100)">'));
    const results = await run(createAshbyDriver({ settleMs: 300, fillTimeoutMs: 500 }), page);
    expect(results[1]).toMatchObject({ fields: [{ key: 'email', status: 'filled' }] });
    expect(results.at(-1)).toEqual({ kind: 'review', step: 'review' });
  });

  it('asks instead of skipping when a required choice names none of the options', async () => {
    const page = await pageWith(entry('Team size', '<label><input type="radio" name="t"> Small</label><label><input type="radio" name="t"> Large</label>', true));
    const results = await run(createAshbyDriver(), page, { answers: { 'team size': 'Enormous' } });
    expect(results).toEqual([{
      kind: 'needs-input', step: 'application',
      questions: [{ key: 'team size', label: 'Team size', type: 'radio', required: true, options: ['Small', 'Large'] }],
    }]);
  });

  it('uploads a file question the form reveals later, and never reads a text answer as a path', async () => {
    const reveal = entry('Portfolio PDF', '<input type="file" onchange="this.nextElementSibling.textContent = this.files[0].name"><span class="ashby-application-form-file-name"></span>', true);
    const page = await pageWith(entry('Resume', '<input type="file" onchange="this.nextElementSibling.textContent = this.files[0].name"><span class="ashby-application-form-file-name"></span>') + entry('Phone', '<input>')
      + `<script>document.querySelector('input:not([type=file])').addEventListener('input', () => {
          if (document.querySelectorAll('input[type=file]').length > 1) return;
          document.querySelector('.ashby-application-form-container').insertAdjacentHTML('beforeend', '${reveal}');
        });</script>`);
    const results = await run(createAshbyDriver({ settleMs: 50, parseStartTimeoutMs: 100 }), page, { resume: realFile, answers: { 'portfolio pdf': otherFile } });
    expect(results.map((result) => result.kind === 'blocked' ? 'blocked' : result.step)).toEqual(['resume', 'resume', 'application', 'voluntary', 'review']);
    // The engine keeps a step's last result: the later one still carries the first upload.
    expect(results[1]).toMatchObject({ fields: [{ key: 'resume', status: 'filled' }, { key: 'portfolio pdf', status: 'filled' }] });
    const text = await pageWith(entry('Why us', '<input type="file">', true));
    expect((await run(createAshbyDriver(), text, { answers: { 'why us': 'Because it is a great place.' } }))[0])
      .toMatchObject({ kind: 'needs-input', questions: [{ key: 'why us', type: 'file' }] });
  });

  it('fails when follow-up questions keep appearing past the budget', async () => {
    const page = await pageWith(entry('Phone', '<input>')
      + `<script>document.querySelector('input').addEventListener('input', () => {
          document.querySelector('.ashby-application-form-container').insertAdjacentHTML('afterbegin', '${entry('Extra', '<input>')}');
        });</script>`);
    await expect(run(createAshbyDriver({ settleMs: 20, refills: 1 }), page)).rejects.toThrow(/never settled/);
  });

  it('works inside a frame, and with a form that has no resume question', async () => {
    const page = await newPage();
    const inner = `<div class="ashby-application-form-container">${entry('Phone', '<input>')}</div>`.replaceAll('"', '&quot;');
    await page.setContent(`<iframe srcdoc="${inner}"></iframe>`);
    const frame = await (await page.locator('iframe').elementHandle())!.contentFrame();
    const results = await run(createAshbyDriver({ fillTimeoutMs: 2_000 }), page, {}, frame!);
    expect(results.map((result) => result.kind === 'blocked' ? 'blocked' : result.step)).toEqual(['resume', 'application', 'voluntary', 'review']);
    expect(results[0]).toMatchObject({ kind: 'filled', step: 'resume', fields: [] });
    expect(results[1]).toMatchObject({ fields: [{ key: 'phone', status: 'filled' }] });
    expect(await frame!.locator('input').inputValue()).toBe('+1 555-0142');
  });

  it('skips an optional resume question the profile cannot answer', async () => {
    const page = await pageWith(entry('Resume', '<input type="file">'));
    const results = await run(createAshbyDriver(), page);
    expect(results[0]).toMatchObject({ kind: 'filled', step: 'resume', fields: [{ key: 'resume', status: 'skipped' }] });
  });

  it('asks for a required resume before touching the form', async () => {
    const page = await pageWith(entry('Resume', '<input type="file">', true));
    const results = await run(createAshbyDriver(), page);
    expect(results).toEqual([{
      kind: 'needs-input', step: 'application',
      questions: [{ key: 'resume', label: 'Resume', type: 'file', required: true }],
    }]);
  });
});
