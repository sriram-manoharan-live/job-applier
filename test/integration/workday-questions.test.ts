import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import type { Page } from 'playwright';
import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { createActionGuard, GuardStop } from '../../src/browser/guard.ts';
import { launchBrowser } from '../../src/browser/launcher.ts';
import { commandRegistry } from '../../src/cli/commands/index.ts';
import { createResumeCommand } from '../../src/cli/commands/resume.ts';
import { createRunCommand } from '../../src/cli/commands/run.ts';
import { main } from '../../src/cli/main.ts';
import { createWorkdayDriver, dangerousActions } from '../../src/drivers/workday/index.ts';
import { fillFields, fillOne } from '../../src/drivers/workday/fields.ts';
import { signedOn } from '../../src/drivers/workday/steps/self-identify.ts';
import type { StepContext } from '../../src/drivers/workday/steps/types.ts';
import { loadDriver } from '../../src/drivers/registry.ts';
import type { EngineDeps } from '../../src/engine/run.ts';
import { normalizeQuestionKey, ProfileSchema } from '../../src/profile/index.ts';
import type { AtsDriver, AtsTarget, RunContext, RunMode, StepResult } from '../../src/types.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { useFixtureServer } from '../support/use-fixture-server.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';

const server = useFixtureServer();
const { openFixture } = useFixtureBrowser(server);

const adultLabel = 'Are you at least 18 years of age?';
const startLabel = 'When could you start?';
const termsLabel = 'I have read and agree to the terms and conditions';
const answers = {
  [normalizeQuestionKey(adultLabel)]: true,
  [normalizeQuestionKey(startLabel)]: 'Immediately',
  [normalizeQuestionKey(termsLabel)]: true,
};
const declined = { gender: 'Decline', race: 'Decline', hispanicLatino: 'Decline', veteran: 'Decline', disability: 'Decline' };

const profileData = (overrides: Record<string, unknown> = {}) => syntheticProfile({
  answers, voluntary: declined, address: { line1: 'Building 1', city: 'Springfield', state: 'NY', postalCode: '00000', country: 'United States' },
  phoneType: 'Mobile', ...overrides,
});
const profile = (overrides: Record<string, unknown> = {}) => ProfileSchema.parse(profileData(overrides));
const voluntary = (overrides: Record<string, string>) => profile({ voluntary: { ...declined, ...overrides } });

const guardFor = (mode: RunMode = 'dry-run') => createActionGuard({ mode, logger: { warn: vi.fn() }, dangerousActions });

function runContext(page: Page, overrides: Partial<RunContext> = {}): RunContext {
  return {
    page, guard: guardFor(), mode: 'dry-run', appId: 'app',
    target: { ats: 'workday', tenant: 'acme', jobId: 'R1', applyUrl: page.url() }, profile: profile(), ...overrides,
  };
}

async function drive(driver: AtsDriver, context: RunContext) {
  const results: StepResult[] = [];
  let error: unknown;
  try {
    for await (const result of driver.steps(context)) results.push(result);
  } catch (caught) {
    error = caught;
  }
  return { results, error };
}

const driver = createWorkdayDriver({ timeoutMs: 3_000 });
const model = (page: Page) => page.evaluate<Record<string, unknown>>('window.__fixture.model');
const clicks = (page: Page) => page.evaluate<string[]>('window.__fixture.clicks');
const open = async (step: string) => (await openFixture(`/workday/apply.html?step=${step}`)).page;
type Filled = Extract<StepResult, { kind: 'filled' }>;
const filled = (results: StepResult[], step: string) => results.find((r): r is Filled => r.kind === 'filled' && r.step === step)!;
const statuses = (result: Filled) => Object.fromEntries(result.fields.map(({ key, status }) => [key, status]));

describe('Application Questions, Voluntary Disclosures and Self Identify, to review', () => {
  it.each(['dry-run', 'live'] as const)('fills all three from the profile and stops at review in %s mode', async (mode) => {
    const page = await open('application-questions');
    const { results, error } = await drive(driver, runContext(page, { mode, guard: guardFor(mode) }));
    expect(error).toBeUndefined();
    expect(results.map((result) => [result.kind, 'step' in result ? result.step : ''])).toEqual([
      ['filled', 'application-questions'], ['filled', 'voluntary-disclosures'], ['filled', 'self-identify'], ['review', 'review'],
    ]);
    const questions = filled(results, 'application-questions');
    // The optional questions the profile has no answer for are left alone.
    expect(questions.fields.map(({ label }) => label)).toEqual([
      'Are you legally authorized to work in the United States?', 'Will you now or in the future require sponsorship?',
      adultLabel, startLabel,
    ]);
    expect(questions.fields.every(({ status }) => status === 'filled')).toBe(true);
    expect(Object.values(statuses(filled(results, 'voluntary-disclosures')))).toEqual(Array(5).fill('filled'));
    expect(statuses(filled(results, 'self-identify'))).toEqual({ name: 'filled', disability: 'filled', dateSigned: 'filled' });
    const today = signedOn(new Date());
    expect(await model(page)).toMatchObject({
      authorized: 'Yes', sponsorship: 'no', adult: 'yes', mondayStart: 'Immediately', notes: '', referral: '',
      gender: 'Not Declared', hispanicOrLatino: "I don't wish to answer", ethnicityDropdown: 'I do not wish to self-identify',
      veteranStatus: "I don't wish to answer", agreementCheckbox: true,
      name: 'Taylor Example', dateSignedOn: `${today.month}/${today.day}/${today.year}`, disabilityStatus: 'decline',
    });
    // Three Save and Continue clicks, and never the Submit button on the review page.
    expect(await clicks(page)).toEqual(['next', 'next', 'next']);
  });

  it('asks for every required question the profile cannot answer, and clicks nothing', async () => {
    const page = await open('application-questions');
    const { results, error } = await drive(driver, runContext(page, { profile: profile({ answers: {} }) }));
    expect(error).toBeUndefined();
    expect(results).toEqual([{
      kind: 'needs-input', step: 'application-questions',
      questions: [
        { key: normalizeQuestionKey(adultLabel), label: adultLabel, required: true, type: 'radio', options: ['Yes', 'No'] },
        {
          key: normalizeQuestionKey(startLabel), label: startLabel, required: true, type: 'select',
          options: ['Immediately', 'In two weeks', 'In a month'],
        },
      ],
    }]);
    expect(await clicks(page)).toEqual([]);
  });

  it('asks for the terms rather than ticking them, and for a blank disclosure', async () => {
    const page = await open('voluntary-disclosures');
    const { results } = await drive(driver, runContext(page, {
      profile: profile({ answers: {}, voluntary: { ...declined, gender: '  ' } }),
    }));
    expect(results).toEqual([{
      kind: 'needs-input', step: 'voluntary-disclosures',
      questions: [
        { key: 'gender', label: 'Gender', required: true, type: 'select', options: ['Male', 'Female', 'Not Declared'] },
        { key: normalizeQuestionKey(termsLabel), label: termsLabel, required: true, type: 'checkbox' },
      ],
    }]);
    expect(await clicks(page)).toEqual([]);
  });

  it.each([
    ['says yes and no in the form’s long words', { race: 'Asian', hispanicLatino: 'Yes', veteran: 'Yes', gender: 'Female', disability: 'Yes' }, {
      ethnicityDropdown: 'Asian (Not Hispanic or Latino) (United States of America)', hispanicOrLatino: 'Yes',
      veteranStatus: 'I identify as one or more of the classifications of protected veteran', gender: 'Female', disabilityStatus: 'yes',
    }],
    ['says no', { race: 'White', hispanicLatino: 'No', veteran: 'No', gender: 'Male', disability: 'No' }, {
      ethnicityDropdown: 'White (Not Hispanic or Latino) (United States of America)', hispanicOrLatino: 'No',
      veteranStatus: 'I am not a protected veteran', gender: 'Male', disabilityStatus: 'no',
    }],
    ['declines in the profile’s own words', {
      race: 'I prefer not to say', hispanicLatino: 'Decline to state', veteran: 'I do not wish to answer',
      gender: 'Prefer not to answer', disability: 'I decline to self-identify',
    }, {
      ethnicityDropdown: 'I do not wish to self-identify', hispanicOrLatino: "I don't wish to answer",
      veteranStatus: "I don't wish to answer", gender: 'Not Declared', disabilityStatus: 'decline',
    }],
  ])('fills the disclosures and CC-305 when the profile %s', async (_why, values, expected) => {
    const page = await open('voluntary-disclosures');
    const { results, error } = await drive(driver, runContext(page, { profile: voluntary(values) }));
    expect(error).toBeUndefined();
    expect(results.at(-1)).toEqual({ kind: 'review', step: 'review' });
    expect(await model(page)).toMatchObject(expected);
  });

  it('clears a box already ticked on the CC-305 form before ticking the one the profile names', async () => {
    const page = await open('self-identify');
    await page.getByRole('checkbox').first().check();
    const { results } = await drive(driver, runContext(page, { profile: voluntary({ disability: 'No' }) }));
    expect(results.at(-1)).toEqual({ kind: 'review', step: 'review' });
    expect((await model(page))['disabilityStatus']).toBe('no');
  });

  it('asks for the disability choice when the profile holds none', async () => {
    const page = await open('self-identify');
    const { results } = await drive(driver, runContext(page, { profile: voluntary({ disability: ' ' }) }));
    expect(results).toEqual([{
      kind: 'needs-input', step: 'self-identify',
      questions: [{
        key: 'disability status', label: 'Disability Status', required: true, type: 'select',
        options: [
          'Yes, I have a disability, or have had one in the past',
          'No, I do not have a disability and have not had one in the past', 'I do not want to answer',
        ],
      }],
    }]);
  });

  it('leaves the date alone on a form that has none', async () => {
    const page = await open('self-identify');
    await page.locator('[data-automation-id="formField-dateSignedOn"]').waitFor();
    await page.evaluate(`document.querySelector('[data-automation-id="formField-dateSignedOn"]').remove()`);
    const { results } = await drive(driver, runContext(page));
    expect(statuses(filled(results, 'self-identify'))).toEqual({ name: 'filled', disability: 'filled' });
    expect(results.at(-1)).toEqual({ kind: 'review', step: 'review' });
  });

  it('never guesses a choice it cannot match: it reports the field and asks for it [R47]', async () => {
    const page = await open('self-identify');
    const { results, error } = await drive(driver, runContext(page, { profile: voluntary({ disability: 'Sometimes' }) }));
    expect(error).toBeUndefined();
    expect(filled(results, 'self-identify').fields).toContainEqual(
      expect.objectContaining({ key: 'disability', status: 'skipped', reason: 'no matching option' }),
    );
    expect(results.at(-1)).toMatchObject({ kind: 'needs-input', step: 'self-identify', questions: [{ key: 'disability' }] });
    expect((await model(page))['disabilityStatus']).toBe('');
  });

  it('does not pick between two options that both fit a decline', async () => {
    const page = await open('voluntary-disclosures');
    await page.locator('[data-automation-id="formField-gender"]').waitFor();
    await page.evaluate(`document.querySelector('[data-automation-id="formField-gender"]')
      .setAttribute('data-options', 'Select One|Decline to answer|I prefer not to answer')`);
    const { results } = await drive(driver, runContext(page));
    expect(filled(results, 'voluntary-disclosures').fields[0]).toMatchObject({
      key: 'gender', status: 'skipped', reason: 'ambiguous option (2 candidates)',
    });
    expect(results.at(-1)).toMatchObject({ kind: 'needs-input', step: 'voluntary-disclosures', questions: [{ key: 'gender' }] });
  });

  it('reaches review without ever clicking Submit, which the guard refuses', async () => {
    const page = await open('review');
    const { results } = await drive(driver, runContext(page));
    expect(results).toEqual([{ kind: 'review', step: 'review' }]);
    expect(await clicks(page)).toEqual([]);
    // And the guard itself refuses a Submit click in dry-run.
    await expect(guardFor()(page.getByRole('button', { name: /submit/i }), { kind: 'click' })).rejects.toBeInstanceOf(GuardStop);
    expect(await clicks(page)).toEqual([]);
  });
});

describe('the field helpers on their own', () => {
  const contextFor = async (html: string): Promise<{ page: Page; context: StepContext }> => {
    const { page } = await openFixture('/workday/widgets.html');
    await page.evaluate(`document.body.innerHTML = ${JSON.stringify(html)}`);
    return { page, context: { root: page, fill: { guard: guardFor(), step: 'test', timeoutMs: 1_000 }, profile: profile(), mode: 'dry-run', tenantHost: 'fixture.test', answerTimeoutMs: 1_000 } };
  };
  const field = (page: Page, id: string) => page.locator(`[data-automation-id="formField-${id}"]`);
  const give = (value: string | boolean | undefined) => ({ value: () => value });

  it('leaves a field the page does not have alone', async () => {
    const { page, context } = await contextFor('');
    expect(await fillOne(context, { container: field(page, 'nope'), ...give('x') })).toBeUndefined();
    expect(await fillFields(context, [{ container: field(page, 'nope'), ...give('x') }])).toEqual({ fields: [] });
  });

  it('reports a required control it cannot read and ignores an optional one', async () => {
    const { page, context } = await contextFor(`
      <div data-automation-id="formField-upload"><label>Upload a file *</label><input type="file"></div>
      <div data-automation-id="formField-maybe"><label>Optional upload</label><input type="file"></div>
      <div data-automation-id="formField-blank"><input type="text" required></div>
      <div data-automation-id="formField-idle"><input type="text"></div>`);
    expect(await fillOne(context, { container: field(page, 'upload'), ...give('x') })).toEqual({
      key: 'upload', step: 'test', status: 'mismatch', reason: 'required control not understood', label: 'Upload a file',
    });
    expect(await fillOne(context, { container: field(page, 'maybe'), ...give('x') })).toBeUndefined();
    // No label at all: nothing to key an answer by, so it is reported (required) or ignored (optional).
    expect(await fillOne(context, { container: field(page, 'blank'), ...give('x') })).toMatchObject({
      key: 'blank', status: 'mismatch',
    });
    expect(await fillOne(context, { container: field(page, 'idle'), ...give('x') })).toBeUndefined();
  });

  it('skips a yes or no control given words, and ticks one given a boolean', async () => {
    const { page, context } = await contextFor(`
      <div data-automation-id="formField-consent"><label><input type="checkbox"> I consent</label></div>`);
    expect(await fillOne(context, { container: field(page, 'consent'), ...give('maybe') })).toEqual({
      key: 'consent', step: 'test', status: 'skipped', reason: 'not a yes or no answer', label: 'I consent',
    });
    expect(await fillOne(context, { container: field(page, 'consent'), ...give(true) })).toMatchObject({ status: 'filled' });
    expect(await page.getByRole('checkbox').isChecked()).toBe(true);
  });

  it('writes a yes or no answer into a text box as the word', async () => {
    const { page, context } = await contextFor(`
      <div data-automation-id="formField-said"><label for="s">Said</label><input id="s" type="text"></div>`);
    expect(await fillOne(context, { container: field(page, 'said'), ...give(false) })).toMatchObject({ status: 'filled' });
    expect(await page.locator('#s').inputValue()).toBe('No');
    expect(await fillOne(context, { container: field(page, 'said'), ...give(true) })).toMatchObject({ status: 'filled' });
    expect(await page.locator('#s').inputValue()).toBe('Yes');
  });

  it('fills a prompt field, and reads a radio group’s choices when asking', async () => {
    const { page, context } = await contextFor(`
      <div data-automation-id="formField-pick"><label id="p">Pick *</label>
        <button type="button" data-automation-id="pick" aria-haspopup="listbox" aria-labelledby="p">Search</button>
        <div data-automation-id="selectedItem"></div></div>
      <div data-automation-id="formField-grp" role="group"><label>Group *</label>
        <label><input type="radio" name="g"> Alpha</label><label><input type="radio" name="g"> Beta</label></div>
      <div data-automation-id="formField-boxes"><label>Boxes *</label>
        <label><input type="checkbox"> One</label><label><input type="checkbox"> Two</label></div>`);
    expect(await fillOne(context, { container: field(page, 'grp'), ...give(undefined) })).toMatchObject({
      type: 'radio', options: ['Alpha', 'Beta'],
    });
    expect(await fillOne(context, { container: field(page, 'boxes'), ...give(undefined) })).toMatchObject({
      type: 'select', options: ['One', 'Two'],
    });
  });

  it('names each box by its own label, however the page attaches it, and ticks the one named', async () => {
    const { page, context } = await contextFor(`
      <div data-automation-id="formField-mixed"><legend>Mixed *</legend>
        <input type="checkbox" id="m1" checked><label for="m1">One</label>
        <label><input type="checkbox"> Two</label>
        <input type="checkbox" id="m3" aria-label="Three">
        <input type="checkbox"></div>`);
    expect(await fillOne(context, { container: field(page, 'mixed'), ...give(undefined) })).toMatchObject({
      type: 'select', options: ['One', 'Two', 'Three'],
    });
    expect(await fillOne(context, { container: field(page, 'mixed'), ...give('Three') })).toMatchObject({ status: 'filled' });
    expect(await Promise.all((await page.getByRole('checkbox').all()).map((box) => box.isChecked())))
      .toEqual([false, false, true, false]);
  });

  it('fills a split date question and asks for one as a date', async () => {
    const { page, context } = await contextFor(`
      <div data-automation-id="formField-start"><label>Start date *</label>
        <input type="text" data-automation-id="dateSectionMonth-input">
        <input type="text" data-automation-id="dateSectionYear-input"></div>`);
    expect(await fillOne(context, { container: field(page, 'start'), ...give(undefined) })).toEqual({
      key: normalizeQuestionKey('Start date'), label: 'Start date', required: true, type: 'date',
    });
    expect(await fillOne(context, { container: field(page, 'start'), ...give(true) })).toMatchObject({
      status: 'skipped', reason: 'not a date',
    });
    expect(await fillOne(context, { container: field(page, 'start'), ...give('2027-01') })).toMatchObject({ key: 'start', status: 'filled' });
    expect(await page.locator('[data-automation-id="dateSectionMonth-input"]').inputValue()).toBe('01');
    expect(await page.locator('[data-automation-id="dateSectionYear-input"]').inputValue()).toBe('2027');
  });

  it('fills the day of a date field that has one, and reports a date with no day', async () => {
    const { page, context } = await contextFor(`
      <div data-automation-id="formField-start"><label>Start date *</label>
        <input type="text" data-automation-id="dateSectionMonth-input">
        <input type="text" data-automation-id="dateSectionDay-input">
        <input type="text" data-automation-id="dateSectionYear-input"></div>`);
    expect(await fillOne(context, { container: field(page, 'start'), ...give('2027-01-04') })).toMatchObject({ status: 'filled' });
    expect(await page.locator('[data-automation-id="dateSectionDay-input"]').inputValue()).toBe('04');
    expect(await fillOne(context, { container: field(page, 'start'), ...give('2027-01') })).toMatchObject({
      status: 'skipped', reason: 'the date has no day',
    });
  });

  it('lets a guard stop through when it reads options, rather than hiding it', async () => {
    const { page, context } = await contextFor(`
      <div data-automation-id="formField-pick"><label id="p">Pick *</label>
        <button type="button" aria-haspopup="listbox" aria-labelledby="p">Select One</button></div>`);
    const stopping = { ...context, fill: { ...context.fill, guard: async () => { throw new GuardStop('submit', 'stop'); } } };
    await expect(fillOne(stopping, { container: field(page, 'pick'), ...give(undefined) })).rejects.toBeInstanceOf(GuardStop);
  });

  it('fills text inputs of every text-like type', async () => {
    const { page, context } = await contextFor(`
      <div data-automation-id="formField-salary"><label for="sal">Desired salary *</label><input id="sal" type="number"></div>`);
    expect(await fillOne(context, { container: field(page, 'salary'), ...give('100000') })).toMatchObject({ status: 'filled' });
    expect(await page.locator('#sal').inputValue()).toBe('100000');
  });

  it('reports a widget that fails when opened again, and asks without options rather than failing the step', async () => {
    const { page, context } = await contextFor(`
      <div data-automation-id="formField-pick"><label id="p">Pick *</label>
        <button type="button" aria-haspopup="listbox" aria-labelledby="p">Select One</button></div>`);
    // A widget that fails when it is opened again: the guard refuses every click after the first.
    let clicked = 0;
    const refusing: StepContext['fill']['guard'] = async (target, action) => {
      if (++clicked > 1) throw new Error('widget gone');
      await context.fill.guard(target, action);
    };
    const fast = { ...context, fill: { ...context.fill, guard: refusing, timeoutMs: 200 } };
    expect(await fillOne(fast, { container: field(page, 'pick'), ...give(true) })).toMatchObject({ key: 'pick', status: 'mismatch' });
    expect(await fillOne(fast, { container: field(page, 'pick'), ...give(undefined) })).toEqual({
      key: normalizeQuestionKey('Pick'), label: 'Pick', required: true, type: 'select',
    });
  });

  it('answers a yes or no from the profile in the form’s long words', async () => {
    const { page, context } = await contextFor(`
      <div data-automation-id="formField-auth"><legend>Are you legally authorized to work here? *</legend>
        <label><input type="radio" name="a"> Yes, I am legally authorized</label>
        <label><input type="radio" name="a"> No, I am not</label></div>`);
    expect(await fillOne(context, { container: field(page, 'auth'), ...give(true) })).toMatchObject({ status: 'filled' });
    expect(await page.getByRole('radio').first().isChecked()).toBe(true);
  });
});

describe('Voluntary Disclosures as tenants vary it', () => {
  const tenantPage = async (extra = '') => {
    const page = await open('voluntary-disclosures');
    await page.locator('[data-automation-id="formField-gender"]').waitFor();
    await page.evaluate(`(() => {
      document.querySelector('[data-automation-id="formField-ethnicityDropdown"]')
        .setAttribute('data-automation-id', 'formField-ethnicityMultiselect');
      document.querySelector('[data-automation-id="applyFlowVoluntaryDisclosuresPage"]')
        .insertAdjacentHTML('beforeend', ${JSON.stringify(extra)});
    })()`);
    return page;
  };

  it('fills race from the profile when the tenant names the field ethnicityMultiselect', async () => {
    const page = await tenantPage();
    const { results, error } = await drive(driver, runContext(page, { profile: voluntary({ race: 'Asian' }) }));
    expect(error).toBeUndefined();
    // Keyed by its own id, which is what a validation error on it is reported under.
    expect(statuses(filled(results, 'voluntary-disclosures'))).toMatchObject({ ethnicityMultiselect: 'filled' });
    expect(await model(page)).toMatchObject({ ethnicityDropdown: 'Asian (Not Hispanic or Latino) (United States of America)' });
  });

  const revealing = (field: string) => `document.querySelector('[data-automation-id="formField-sponsorship"]').addEventListener('change', () => {
      document.querySelector('[data-automation-id="formField-sponsorship"]').insertAdjacentHTML('afterend', ${JSON.stringify(field)});
    }, { once: true })`;

  it('fills the questions after one that, once answered, reveals an optional follow-up', async () => {
    const page = await open('application-questions');
    await page.locator('[data-automation-id="formField-sponsorship"]').waitFor();
    await page.evaluate(revealing('<div data-automation-id="formField-followUp"><label for="fu">Which visa?</label><input id="fu" type="text"></div>'));
    const { results } = await drive(driver, runContext(page));
    expect(filled(results, 'application-questions').fields.map(({ key }) => key))
      .toEqual(['authorized', 'sponsorship', 'adult', 'mondayStart']);
    expect(await model(page)).toMatchObject({ adult: 'yes', mondayStart: 'Immediately' });
  });

  it('asks for a required follow-up that answering reveals, and does not advance', async () => {
    const page = await open('application-questions');
    await page.locator('[data-automation-id="formField-sponsorship"]').waitFor();
    await page.evaluate(revealing('<div data-automation-id="formField-followUp"><label for="fu">Which visa? *</label><input id="fu" type="text"></div>'));
    const { results } = await drive(driver, runContext(page));
    expect(results).toEqual([{
      kind: 'needs-input', step: 'application-questions',
      questions: [{ key: normalizeQuestionKey('Which visa?'), label: 'Which visa?', required: true, type: 'text' }],
    }]);
    expect(await clicks(page)).toEqual([]);
  });

  it('leaves a conditional question alone while the page keeps it hidden', async () => {
    const page = await open('application-questions');
    await page.locator('[data-automation-id="formField-notes"]').waitFor();
    await page.evaluate(`document.querySelector('[data-automation-id="formField-notes"]').insertAdjacentHTML('afterend',
      '<div data-automation-id="formField-hiddenAsk" hidden><label for="h">Explain *</label><input id="h" type="text" required></div>')`);
    const { results } = await drive(driver, runContext(page));
    expect(results.map((result) => result.kind)).toEqual(['filled', 'filled', 'filled', 'review']);
  });

  it('keeps fields that share an id apart', async () => {
    const page = await open('application-questions');
    await page.locator('[data-automation-id="formField-notes"]').waitFor();
    await page.evaluate(`document.querySelector('[data-automation-id="formField-notes"]').insertAdjacentHTML('afterend',
      '<div data-automation-id="formField-notes"><label for="n2">Are you at least 18 years of age?</label><input id="n2" type="text"></div>');
      document.getElementById('n2').addEventListener('input', (event) => { window.typedInto = event.target.value; })`);
    const { results } = await drive(driver, runContext(page));
    expect(filled(results, 'application-questions').fields.map(({ label }) => label)).toContain(adultLabel);
    expect(await page.evaluate('window.typedInto')).toBe('Yes');
  });

  it('asks for a required field the tenant adds that the profile cannot answer', async () => {
    const page = await tenantPage(`<div data-automation-id="formField-pronouns">
      <label for="pr">Preferred pronouns *</label><input id="pr" type="text"></div>`);
    const { results } = await drive(driver, runContext(page));
    expect(results).toEqual([{
      kind: 'needs-input', step: 'voluntary-disclosures',
      questions: [{ key: normalizeQuestionKey('Preferred pronouns'), label: 'Preferred pronouns', required: true, type: 'text' }],
    }]);
    expect(await clicks(page)).toEqual([]);
  });
});

describe('Self Identify', () => {
  it('writes the date as the form takes it', () => {
    expect(signedOn(new Date(2026, 0, 5))).toEqual({ month: '01', day: '05', year: '2026' });
    expect(signedOn(new Date(2026, 11, 31))).toEqual({ month: '12', day: '31', year: '2026' });
  });
});

describe('Application Questions through the engine', () => {
  let home: string;
  const url = (query: string) => `${inject('fixtureOrigin')}/workday/apply.html${query}`;
  const target = (applyUrl: string): AtsTarget => ({ ats: 'workday', tenant: 'acme', jobId: 'R1', applyUrl });
  const profilePath = () => path.join(home, 'profile.json');

  beforeEach(async () => {
    home = await mkdtemp(path.join(tmpdir(), 'ja-workday-q-'));
    vi.stubEnv('JOB_APPLIER_HOME', home);
    await writeFile(profilePath(), JSON.stringify(profileData({
      dummy: true, answers: { [normalizeQuestionKey(termsLabel)]: true },
    })), { mode: 0o600 });
    await writeFile(path.join(home, 'resume.pdf'), '%PDF-1.4 fake', { mode: 0o600 });
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  });

  async function cli(applyUrl: string, args: string[]) {
    const deps: Partial<EngineDeps> = {
      resolve: async () => target(applyUrl),
      getJobHints: async () => ({ open: 'unknown', expectedQuestions: [] }),
      detect: async (page) => ({ kind: 'detected', ats: 'workday', via: 'page', frame: page.mainFrame() }),
      loadDriver: (ats) => loadDriver(ats),
      acquireLock: async () => async () => undefined,
      launch: launchBrowser,
    };
    const out = { write: vi.fn<(text: string) => void>() };
    const err = { write: vi.fn<(text: string) => void>() };
    const input = new PassThrough();
    input.end();
    const registry = { ...commandRegistry, apply: createRunCommand('review', deps), resume: createResumeCommand(deps) };
    const code = await main([...args, '--json', '--headless', '--profile', profilePath()], out, err,
      { registry, io: { input, isTTY: false } });
    return { code, result: JSON.parse(out.write.mock.calls.map(([text]) => text).join('')) as Record<string, unknown> };
  }

  it('stops with exit 10 for an unknown required question, then resumes at Application Questions to review', async () => {
    const applyUrl = url('?step=application-questions');
    const stopped = await cli(applyUrl, [applyUrl]);
    expect(stopped.code).toBe(10);
    expect(stopped.result).toMatchObject({ status: 'needs-input', step: 'application-questions' });
    expect(stopped.result['pendingQuestions']).toEqual([
      { key: normalizeQuestionKey(adultLabel), label: adultLabel, type: 'radio', options: ['Yes', 'No'], required: true },
      {
        key: normalizeQuestionKey(startLabel), label: startLabel, type: 'select',
        options: ['Immediately', 'In two weeks', 'In a month'], required: true,
      },
    ]);

    const file = path.join(home, 'answers.json');
    await writeFile(file, JSON.stringify({ [adultLabel]: 'Yes', [startLabel]: 'In two weeks' }), { mode: 0o600 });
    const id = (stopped.result as { appId: string }).appId;
    const resumed = await cli(applyUrl, ['resume', id, '--answers', file]);
    expect(resumed.result).toMatchObject({ status: 'review' });
    expect(resumed.code).toBe(0);
    const saved = JSON.parse(await readFile(profilePath(), 'utf8')) as { answers: Record<string, unknown> };
    expect(saved.answers[normalizeQuestionKey(startLabel)]).toBe('In two weeks');
  }, 180_000);
});
