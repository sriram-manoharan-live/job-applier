import type { Page } from 'playwright';
import { describe, expect, it, vi } from 'vitest';
import { createActionGuard, GuardStop } from '../../src/browser/guard.ts';
import { StepMarkerMissing } from '../../src/drivers/workday/errors.ts';
import { createWorkdayDriver, dangerousActions } from '../../src/drivers/workday/index.ts';
import { advance, currentStep, walk } from '../../src/drivers/workday/navigator.ts';
import { byId, common, locate, locateAll } from '../../src/drivers/workday/selectors.ts';
import { loadSteps } from '../../src/drivers/workday/steps/index.ts';
import type { WorkdayStep } from '../../src/drivers/workday/steps/types.ts';
import {
  dropdownOptions, fillCheck, fillChoice, fillDate, fillDropdown, fillPrompt, promptOptions,
} from '../../src/drivers/workday/widgets.ts';
import type { FillContext } from '../../src/fill/primitives/core.ts';
import { normalizeQuestionKey, ProfileSchema } from '../../src/profile/index.ts';
import type { AtsDriver, RunContext, RunMode, StepResult } from '../../src/types.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { useFixtureServer } from '../support/use-fixture-server.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';

const server = useFixtureServer();
const { openFixture, newPage } = useFixtureBrowser(server);

const sourceLabel = 'How Did You Hear About Us?';
const workerLabel = 'Have you previously worked for this company?';
const profile = (overrides: Record<string, unknown> = {}) => ProfileSchema.parse(syntheticProfile({
  address: { line1: 'Building 1', city: 'Springfield', state: 'NY', postalCode: '00000', country: 'United States' },
  phoneType: 'Mobile',
  answers: { [normalizeQuestionKey(sourceLabel)]: 'Job board', [normalizeQuestionKey(workerLabel)]: false },
  ...overrides,
}));

const guardFor = (mode: RunMode = 'dry-run') =>
  createActionGuard({ mode, logger: { warn: vi.fn() }, dangerousActions });

function runContext(page: Page, overrides: Partial<RunContext> = {}): RunContext {
  return {
    page, guard: guardFor(), mode: 'dry-run', appId: 'app',
    target: { ats: 'workday', tenant: 'acme', jobId: 'R1', applyUrl: page.url() },
    profile: profile(), ...overrides,
  };
}

/** Everything the driver yielded, and the error that ended it, if any. */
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
const open = async (query = '') => (await openFixture(`/workday/apply.html${query}`)).page;
const kinds = (results: StepResult[]) => results.map((result) => result.kind);

describe('My Information from the signed-in fixture', () => {
  it('fills every field, reads it back and advances to the next step', async () => {
    const page = await open();
    const { results, error } = await drive(driver, runContext(page));
    const [first] = results;
    expect(first).toMatchObject({ kind: 'filled', step: 'my-information' });
    const { fields } = first as Extract<StepResult, { kind: 'filled' }>;
    // Address line 2 and the extension are optional and the profile has no value for them.
    expect(fields.map(({ key }) => key)).toEqual([
      'source', 'previousWorker', 'country', 'firstName', 'lastName', 'addressLine1', 'city', 'state',
      'postalCode', 'email', 'phoneType', 'phoneNumber',
    ]);
    expect(fields.every(({ status }) => status === 'filled')).toBe(true);
    expect(fields.find(({ key }) => key === 'firstName')?.label).toBe('Legal First Name');
    expect(await model(page)).toMatchObject({
      source: 'Job board', candidateIsPreviousWorker: 'no', country: 'United States of America',
      legalNameSection_firstName: 'Taylor', legalNameSection_lastName: 'Example',
      addressSection_addressLine1: 'Building 1', addressSection_city: 'Springfield',
      addressSection_countryRegion: 'New York', addressSection_postalCode: '00000',
      email: 'taylor@example.com', 'phone-device-type': 'Mobile', 'phone-number': '555-0142',
    });
    expect(await clicks(page)).toEqual(['next', 'next']);
    // It advanced through My Experience (nothing to fill, no resume) and asks at Application Questions, which has no answers.
    expect(await locate(page, byId('applyFlowPrimaryQuestionsPage')).isVisible()).toBe(true);
    expect(kinds(results)).toEqual(['filled', 'filled', 'needs-input']);
    expect(results[2]).toMatchObject({ kind: 'needs-input', step: 'application-questions' });
    expect(error).toBeUndefined();
  });

  it('asks for what the page requires and the profile cannot answer, and clicks nothing', async () => {
    const page = await open();
    const { results, error } = await drive(driver, runContext(page, { profile: profile({ answers: {}, phoneType: undefined }) }));
    expect(error).toBeUndefined();
    expect(results).toEqual([{
      kind: 'needs-input', step: 'my-information',
      questions: [
        {
          key: normalizeQuestionKey(sourceLabel), label: sourceLabel, required: true, type: 'select',
          options: ['Job board', 'Company website', 'Employee referral', 'Other'],
        },
        { key: normalizeQuestionKey(workerLabel), label: workerLabel, required: true, type: 'radio', options: ['Yes', 'No'] },
        { key: 'phone device type', label: 'Phone Device Type', required: true, type: 'select', options: ['Home', 'Mobile', 'Work'] },
      ],
    }]);
    expect(await clicks(page)).toEqual([]);
  });

  it('asks for required fields the profile has no usable answer for, text included', async () => {
    const page = await open();
    const answers = { [normalizeQuestionKey(sourceLabel)]: 'Job board', [normalizeQuestionKey(workerLabel)]: false, city: true };
    const { results } = await drive(driver, runContext(page, { profile: profile({ address: undefined, answers }) }));
    expect(results).toMatchObject([{
      kind: 'needs-input',
      questions: [
        { label: 'Country', type: 'select' }, { label: 'Address Line 1', type: 'text' },
        { label: 'City', type: 'text' }, { label: 'State', type: 'select' }, { label: 'Postal Code', type: 'text' },
      ],
    }]);
  });
});

describe('a tenant with a smaller form', () => {
  it('skips fields the page does not have and falls back to the default label when one has none', async () => {
    const page = await newPage();
    await page.setContent(`<div data-automation-id="formField-addressSection_city">
      <input data-automation-id="addressSection_city" type="text"></div>`);
    const mine = (await loadSteps()).find((step) => step.name === 'my-information')!;
    const result = await mine.fill({ root: page, fill: { guard: guardFor(), step: 'my-information', timeoutMs: 1_500 }, profile: profile(), mode: 'dry-run', tenantHost: 'fixture.test', answerTimeoutMs: 1_000 });
    expect(result).toEqual({ fields: [{ key: 'city', step: 'my-information', status: 'filled', label: 'City' }] });
    expect(await locate(page, byId('addressSection_city')).inputValue()).toBe('Springfield');
  });
});

describe('reading the page', () => {
  const mine = async () => (await loadSteps()).find((step) => step.name === 'my-information')!;
  const fillOn = async (page: Page, overrides: Record<string, unknown>) => (await mine()).fill({
    root: page, fill: { guard: guardFor(), step: 'my-information', timeoutMs: 1_500 }, profile: profile(overrides), mode: 'dry-run', tenantHost: 'fixture.test', answerTimeoutMs: 1_000,
  });

  it('types only the national number, keeping digits when the country code is not certain', async () => {
    const page = await newPage();
    const typed: Record<string, string> = {};
    for (const phone of ['+14155550142', '+1 415-555-0142', '+44 20 7946 0000', '+1(415) 555-0142', '+4420794600', '555-0142']) {
      await page.setContent(`<div data-automation-id="formField-phone-number">
        <input data-automation-id="phone-number" type="text"></div>`);
      await fillOn(page, { contact: { email: 'taylor@example.com', phone } });
      typed[phone] = await locate(page, byId('phone-number')).inputValue();
    }
    expect(typed).toEqual({
      '+14155550142': '4155550142', '+1 415-555-0142': '415-555-0142', '+44 20 7946 0000': '20 7946 0000',
      '+1(415) 555-0142': '(415) 555-0142', '+4420794600': '+4420794600', '555-0142': '555-0142',
    });
  });

  it('ignores an error message the page keeps hidden', async () => {
    const page = await newPage();
    await page.setContent(`<section data-automation-id="applyFlowMyInfoPage">x</section>
      <button data-automation-id="bottom-navigation-next-button" onclick="
        document.querySelector('section').insertAdjacentHTML('beforeend', '<div data-automation-id=errorMessage hidden>Template</div>');
        setTimeout(() => document.querySelector('section').remove(), 700)">Save and Continue</button>`);
    expect(await advance(page, { name: 'my-information', order: 1, marker: byId('applyFlowMyInfoPage'), selectors: {}, fill: async () => ({ fields: [] }) },
      { guard: guardFor(), step: 'navigation', timeoutMs: 1_000 })).toEqual({ kind: 'advanced' });
  });

  it('asks for fields required by a legend, by aria-required or by a bare asterisk', async () => {
    const page = await newPage();
    await page.setContent(`
      <div data-automation-id="formField-candidateIsPreviousWorker"><fieldset>
        <legend>Have you worked here before? *</legend>
        <label><input type="radio" name="w" value="yes"> Yes</label><label><input type="radio" name="w" value="no"> No</label>
        <label><input type="radio" name="w" value="rehire"> Rehire  eligible</label>
      </fieldset></div>
      <div data-automation-id="formField-addressSection_city"><label><span>*</span></label>
        <input data-automation-id="addressSection_city" type="text"></div>
      <div data-automation-id="formField-addressSection_postalCode"><label>Zip</label>
        <input data-automation-id="addressSection_postalCode" type="text" aria-required="true"></div>
      <div data-automation-id="formField-addressSection_addressLine2"><label>Line 2</label>
        <input data-automation-id="addressSection_addressLine2" type="text"></div>`);
    expect(await fillOn(page, { address: undefined, answers: {} })).toEqual({ questions: [
      { key: normalizeQuestionKey('Have you worked here before?'), label: 'Have you worked here before?', required: true, type: 'radio', options: ['Yes', 'No', 'Rehire eligible'] },
      { key: 'city', label: 'City', required: true, type: 'text' },
      { key: 'zip', label: 'Zip', required: true, type: 'text' },
    ] });
  });
});

describe('validation after Next', () => {
  it('fixes a field the page cleared and advances again', async () => {
    const page = await open('?inject=phone-number');
    const { results, error } = await drive(driver, runContext(page));
    expect(kinds(results)).toEqual(['filled', 'filled', 'filled', 'needs-input']);
    expect(results.slice(0, 2).every((result) => result.kind === 'filled' && result.fields.every((f) => f.status === 'filled'))).toBe(true);
    expect((await model(page))['phone-number']).toBe('555-0142');
    expect(await clicks(page)).toEqual(['next', 'next', 'next']);
    expect(results[3]).toMatchObject({ kind: 'needs-input', step: 'application-questions' });
    expect(error).toBeUndefined();
  });

  it('reports an error it cannot fix and asks the candidate about that field [R47]', async () => {
    const page = await open('?reject=phone-number');
    const { results, error } = await drive(driver, runContext(page));
    expect(error).toBeUndefined();
    expect(kinds(results)).toEqual(['filled', 'filled', 'filled', 'needs-input']);
    const reported = results[2] as Extract<StepResult, { kind: 'filled' }>;
    expect(reported.fields.filter(({ status }) => status === 'mismatch')).toEqual([{
      key: 'phoneNumber', step: 'my-information', status: 'mismatch', reason: 'validation error',
      label: 'Error: Phone Number is required',
    }]);
    expect(results[3]).toEqual({ kind: 'needs-input', step: 'my-information', questions: [
      { key: 'phoneNumber', label: 'Phone Number: Error: Phone Number is required', type: 'text', required: true },
    ] });
    expect(await clicks(page)).toEqual(['next', 'next']);
    // The page is left where it is, with the error showing, for the candidate.
    expect(await locateAll(page, common.errorMessage).count()).toBe(1);
  });
});

describe('step markers', () => {
  it('fails loudly, naming the step it expected next', async () => {
    const page = await open('?nomarker=my-experience');
    const { results, error } = await drive(createWorkdayDriver({ timeoutMs: 1_000 }), runContext(page));
    expect(kinds(results)).toEqual(['filled']);
    expect(error).toBeInstanceOf(StepMarkerMissing);
    expect((error as Error).message).toMatch(/^Workday step marker missing: my-experience \(no step marker is visible at \/workday\/apply\.html\)$/);
  });

  it('names every step when it cannot tell where the flow started', async () => {
    const page = await open('?step=review&nomarker=review');
    const { results, error } = await drive(createWorkdayDriver({ timeoutMs: 1_000 }), runContext(page));
    expect(results).toEqual([]);
    expect((error as Error).message).toContain('one of start, account, my-information, my-experience');
    expect(await clicks(page)).toEqual([]);
  });

  it('refuses a page showing two steps', async () => {
    const page = await newPage();
    await page.setContent('<p data-automation-id="applyFlowMyInfoPage">a</p><p data-automation-id="applyFlowMyExpPage">b</p>');
    const steps = await loadSteps();
    await expect(currentStep(page, steps, undefined, { guard: guardFor(), step: 'x', timeoutMs: 500 }))
      .rejects.toThrow('more than one step marker: my-information, my-experience');
  });

  it('names the page without a usable address', async () => {
    const page = await newPage();
    const steps = await loadSteps();
    const lookup = currentStep({ ...page, url: () => 'not a url', locator: page.locator.bind(page),
      getByRole: page.getByRole.bind(page) } as unknown as Page, steps, undefined, { guard: guardFor(), step: 'x', timeoutMs: 300 });
    await expect(lookup).rejects.toThrow('no step marker is visible at the page');
  });
});

describe('the review page', () => {
  it('yields review without clicking Submit', async () => {
    const page = await open('?step=review');
    const { results, error } = await drive(driver, runContext(page));
    expect(error).toBeUndefined();
    expect(results).toEqual([{ kind: 'review', step: 'review' }]);
    expect(await clicks(page)).toEqual([]);
  });

  it('has the guard stop a click on Submit, in dry-run and in live mode', async () => {
    for (const mode of ['dry-run', 'live'] as const) {
      const page = await open('?step=review');
      await page.locator('[data-automation-id="applyFlowReviewPage"]').waitFor();
      const submit = locate(page, common.next);
      await expect(guardFor(mode)(submit, { kind: 'click' })).rejects.toBeInstanceOf(GuardStop);
      expect(await clicks(page)).toEqual([]);
    }
  });

  it('lets Save and Continue through the guard', async () => {
    const page = await open();
    await locate(page, byId('applyFlowMyInfoPage')).waitFor();
    await guardFor()(locate(page, common.next), { kind: 'click' });
    expect(await clicks(page)).toEqual(['next']);
  });
});

describe('the navigator on its own', () => {
  const ctx = (): FillContext => ({ guard: guardFor(), step: 'navigation', timeoutMs: 500 });
  const fakeStep = (fill: WorkdayStep['fill']): WorkdayStep => ({
    name: 'my-information', order: 1, marker: byId('applyFlowMyInfoPage'), selectors: {}, fill,
  });
  const review = async (): Promise<WorkdayStep> => (await loadSteps()).find((step) => step.name === 'review')!;

  it('reports a page that neither advances nor shows errors', async () => {
    const page = await newPage();
    await page.setContent(`<section data-automation-id="applyFlowMyInfoPage">x</section>
      <button data-automation-id="bottom-navigation-next-button">Save and Continue</button>`);
    await expect(advance(page, fakeStep(async () => ({ fields: [] })), ctx()))
      .rejects.toThrow('Workday step my-information did not advance and showed no validation errors');
  });

  it('keys an error by its field, by its container, or as validation', async () => {
    const page = await newPage();
    await page.setContent(`<section data-automation-id="applyFlowMyInfoPage">
      <div data-automation-id="formField-known"><div data-automation-id="errorMessage">  Known   broke </div></div>
      <div data-automation-id="formField-other"><div data-automation-id="errorMessage">Other broke</div></div>
      <div data-automation-id="errorMessage">Loose</div></section>
      <button data-automation-id="bottom-navigation-next-button">Save and Continue</button>`);
    const step = { ...fakeStep(async () => ({ fields: [] })), selectors: { named: byId('known') } };
    expect(await advance(page, step, ctx())).toEqual({ kind: 'errors', errors: [
      { key: 'named', message: 'Known broke' }, { key: 'other', message: 'Other broke' },
      { key: 'validation', message: 'Loose' },
    ] });
  });

  it('stops for questions that only appear on the second fill', async () => {
    const page = await open('?step=my-information');
    const fill = vi.fn<WorkdayStep['fill']>()
      .mockResolvedValueOnce({ fields: [] })
      .mockResolvedValueOnce({ questions: [{ key: 'q', label: 'Q', type: 'text', required: true }] });
    const results: StepResult[] = [];
    for await (const result of walk(runContext(page), [fakeStep(fill), await review()], 3_000)) results.push(result);
    expect(kinds(results)).toEqual(['filled', 'needs-input']);
    expect(await clicks(page)).toEqual(['next']);
  });

  it('refuses a step that comes back after it advanced, instead of clicking Next again', async () => {
    const page = await open('?bounce=my-information');
    const { results, error } = await drive(driver, runContext(page));
    expect(kinds(results)).toEqual(['filled']);
    expect(String(error)).toContain('Workday returned to page my-information after my-information advanced');
    expect(await clicks(page)).toEqual(['next']);
  });

  it('reports a step Workday sends back with a server-side error, and asks about it [R47]', async () => {
    const page = await open('?serverreject=phone-number');
    const { results, error } = await drive(driver, runContext(page));
    expect(error).toBeUndefined();
    expect(kinds(results)).toEqual(['filled', 'filled', 'needs-input']);
    // The fields filled before stay in the result, with only the rejected one marked.
    const [first, again] = results as Extract<StepResult, { kind: 'filled' }>[];
    expect(again!.fields.map(({ key }) => key)).toEqual(first!.fields.map(({ key }) => key));
    expect(again!.fields.filter(({ status }) => status === 'mismatch')).toEqual([{
      key: 'phoneNumber', step: 'my-information', status: 'mismatch', reason: 'validation error',
      label: 'Error: the server rejected this value',
    }]);
    expect(results[2]).toMatchObject({ kind: 'needs-input', step: 'my-information', questions: [{ key: 'phoneNumber' }] });
    expect(await clicks(page)).toEqual(['next']);
  });

  it('takes errors on the page Next led to as advancing, not as this step failing', async () => {
    const page = await newPage();
    await page.setContent(`<div id="slot"><section data-automation-id="applyFlowMyInfoPage">x</section></div>
      <button data-automation-id="bottom-navigation-next-button" onclick="document.getElementById('slot').innerHTML =
        '<section data-automation-id=applyFlowMyExperiencePage><div data-automation-id=errorMessage>Draft invalid</div></section>'">Save and Continue</button>`);
    expect(await advance(page, fakeStep(async () => ({ fields: [] })), ctx())).toEqual({ kind: 'advanced' });
  });

  it('does not credit an earlier step with the fields of the step just left', async () => {
    const page = await newPage();
    await page.setContent(`<div id="slot"><section data-automation-id="applyFlowMyInfoPage">a</section></div>
      <button data-automation-id="bottom-navigation-next-button" onclick="
        const slot = document.getElementById('slot');
        slot.innerHTML = slot.dataset.n
          ? '<section data-automation-id=applyFlowMyInfoPage>a<div data-automation-id=errorMessage>Back again</div></section>'
          : '<section data-automation-id=applyFlowMyExperiencePage>b</section>';
        slot.dataset.n = 1">Save and Continue</button>`);
    const field = (key: string) => ({ key, step: 'x', status: 'filled' as const });
    const first = fakeStep(async () => ({ fields: [field('a')] }));
    const second: WorkdayStep = { ...first, name: 'my-experience', order: 2, marker: byId('applyFlowMyExperiencePage'),
      fill: async () => ({ fields: [field('b')] }) };
    const results: StepResult[] = [];
    for await (const result of walk(runContext(page), [first, second], 3_000)) results.push(result);
    expect(results.at(-2)).toEqual({ kind: 'filled', step: 'my-information', fields: [
      { key: 'validation', step: 'my-information', status: 'mismatch', reason: 'validation error', label: 'Back again' },
    ] });
    expect(results.at(-1)).toMatchObject({ kind: 'needs-input', step: 'my-information' });
  });

  it('tries Next once more on a step that neither leaves nor complains, then stops [R47]', async () => {
    const page = await newPage();
    await page.setContent(`<section data-automation-id="applyFlowMyInfoPage">x</section>
      <button data-automation-id="bottom-navigation-next-button" onclick="window.nexts = (window.nexts ?? 0) + 1">Save and Continue</button>`);
    const results: StepResult[] = [];
    let error: unknown;
    try {
      for await (const result of walk(runContext(page), [fakeStep(async () => ({ fields: [] }))], 500)) results.push(result);
    } catch (caught) {
      error = caught;
    }
    expect(kinds(results)).toEqual(['filled']);
    expect(String(error)).toBe('WalkStop: Workday stayed on page my-information after Next twice, with no error shown');
    expect(await page.evaluate('window.nexts')).toBe(2);
  });

  it('lets a guard stop on Next through, rather than calling the step stuck', async () => {
    const page = await newPage();
    await page.setContent(`<section data-automation-id="applyFlowMyInfoPage">x</section>
      <button data-automation-id="bottom-navigation-next-button">Submit</button>`);
    const walking = walk(runContext(page), [fakeStep(async () => ({ fields: [] }))], 500);
    await walking.next();
    await expect(walking.next()).rejects.toBeInstanceOf(GuardStop);
  });

  it('stops blocked when a step says the run cannot go on by itself', async () => {
    const page = await open('?step=my-information');
    const blocked = fakeStep(async () => ({ blocked: { reason: 'captcha', detail: 'a CAPTCHA is on the page' } }));
    const results: StepResult[] = [];
    for await (const result of walk(runContext(page), [blocked], 3_000)) results.push(result);
    expect(results).toEqual([{ kind: 'blocked', reason: 'captcha', detail: 'a CAPTCHA is on the page' }]);
    expect(await clicks(page)).toEqual([]);
  });

  it("leaves a step by the step's own button when it has one", async () => {
    const page = await newPage();
    await page.setContent(`<section data-automation-id="applyFlowMyInfoPage">x</section>
      <button data-automation-id="bottom-navigation-next-button">Save and Continue</button>
      <button data-automation-id="ownNext" onclick="document.querySelector('section').remove()">Continue</button>`);
    const step = { ...fakeStep(async () => ({ fields: [] })), next: byId('ownNext') };
    expect(await advance(page, step, ctx())).toEqual({ kind: 'advanced' });
  });

  it('waits past the errors of the last Next for the answer to this one', async () => {
    const page = await newPage();
    await page.setContent(`<section data-automation-id="applyFlowMyInfoPage">
      <div data-automation-id="errorMessage">Old</div></section>
      <button data-automation-id="bottom-navigation-next-button"
        onclick="setTimeout(() => document.querySelector('section').remove(), 200)">Save and Continue</button>`);
    expect(await advance(page, fakeStep(async () => ({ fields: [] })), ctx())).toEqual({ kind: 'advanced' });
  });

  it('keeps a step it ran through when Workday skips the next one', async () => {
    const page = await open('?step=my-information');
    const done = fakeStep(async () => {
      // The candidate (or Workday) has already filled the form: nothing to type, but the model must know.
      await page.evaluate(() => {
        const { model } = (globalThis as unknown as { __fixture: { model: Record<string, unknown> } }).__fixture;
        for (const name of Object.keys(model)) model[name] = 'x';
      });
      return { fields: [] };
    });
    const results: StepResult[] = [];
    const steps = [done, { ...(await review()), marker: byId('applyFlowMyExpPage') }];
    for await (const result of walk(runContext(page), steps, 3_000)) results.push(result);
    expect(kinds(results)).toEqual(['filled', 'review']);
  });
});

describe('selectors', () => {
  it('falls back to the ARIA role and name when the automation id is gone', async () => {
    const page = await newPage();
    await page.setContent('<button>Save and Continue</button><input aria-label="Other">');
    expect(await locate(page, common.next).count()).toBe(1);
    expect(await locate(page, byId('nothing')).count()).toBe(0);
    await page.setContent('<button data-automation-id="bottom-navigation-next-button">Next</button>');
    expect(await locate(page, common.next).count()).toBe(1);
    expect(await locate(page, { automationId: 'x', role: 'button' }).count()).toBe(1);
    // An earlier button that fits the fallback never wins over the automation id, and Submit never fits.
    await page.setContent(`<button>Next</button><button>Submit</button>
      <button data-automation-id="bottom-navigation-next-button">Save and Continue</button>`);
    expect(await locate(page, common.next).innerText()).toBe('Save and Continue');
    await page.setContent('<button>Submit</button><button>Next month</button>');
    expect(await locate(page, common.next).count()).toBe(0);
  });
});

describe('the driver', () => {
  it('recognises Workday URLs and pages', async () => {
    expect(driver.matches(new URL('https://acme.wd5.myworkdayjobs.com/en-US/External/job/Remote/Engineer_R1/apply'))).toBe(true);
    expect(driver.matches(new URL('https://jobs.example.com/apply'))).toBe(false);
    expect(await driver.confirm((await open()))).toBe(true);
    expect(await driver.confirm(await newPage())).toBe(false);
  });

  it('reads the application out of a frame when given one', async () => {
    const page = await newPage();
    await page.goto(server().url('/workday/apply.html?step=review'));
    const { results } = await drive(driver, runContext(page, { frame: page.mainFrame() }));
    expect(results).toEqual([{ kind: 'review', step: 'review' }]);
  });
});

describe('Workday widgets', () => {
  const ctx = (): FillContext => ({ guard: guardFor(), step: 'widgets', timeoutMs: 1_500 });
  const widgets = async (query = '') => (await openFixture(`/workday/widgets.html${query}`)).page;
  const field = (page: Page, id: string) => locate(page, { automationId: `formField-${id}` });
  const button = (page: Page, id: string) => locate(page, byId(id));

  it('fills a prompt popup, then leaves a matching choice alone', async () => {
    const page = await widgets();
    const source = (value: string) => ({
      key: 'source', trigger: button(page, 'source'), selected: locate(page, common.selectedItem), value,
    });
    expect(await fillPrompt(ctx(), page, source('Company website'))).toMatchObject({ status: 'filled' });
    expect((await model(page))['source']).toBe('Company website');
    const before = (await page.evaluate<number>('document.querySelectorAll("[role=option]").length'));
    expect(await fillPrompt(ctx(), page, source('company website'))).toMatchObject({ status: 'filled' });
    expect(before).toBeGreaterThan(0);
    expect(await fillPrompt(ctx(), page, source('Astronaut'))).toMatchObject({ status: 'skipped', reason: 'no matching option' });
  });

  it('fills a dropdown, reads the text back and reuses an open list', async () => {
    const page = await widgets();
    const level = (value: string) => ({ key: 'level', button: button(page, 'level'), value });
    expect(await fillDropdown(ctx(), page, level('doctorate'))).toEqual({ key: 'level', step: 'widgets', status: 'filled' });
    expect((await model(page))['level']).toBe('Doctorate');
    expect(await fillDropdown(ctx(), page, level('Doctorate'))).toMatchObject({ status: 'filled' });
    await button(page, 'level').click();
    expect(await fillDropdown(ctx(), page, level('Bachelor\'s Degree'))).toMatchObject({ status: 'filled' });
    expect((await model(page))['level']).toBe('Bachelor\'s Degree');
  });

  it('skips a dropdown with no match, an ambiguous match or no options, and closes the list', async () => {
    const page = await widgets();
    const none = await fillDropdown(ctx(), page, { key: 'level', button: button(page, 'level'), value: 'Associate' });
    expect(none).toMatchObject({ status: 'skipped', reason: 'no matching option' });
    expect(await button(page, 'level').getAttribute('aria-expanded')).toBe('false');
    const twin = await fillDropdown(ctx(), page, { key: 'twin', button: button(page, 'twin'), value: 'Senior Engineer' });
    expect(twin).toMatchObject({ status: 'skipped' });
    const empty = await fillDropdown(ctx(), page, { key: 'empty', button: button(page, 'empty'), value: 'Anything' });
    expect(empty).toMatchObject({ status: 'skipped', reason: 'no options' });
    expect((await model(page))['level']).toBe('');
  });

  it('picks an option by its text when its aria-label says something else', async () => {
    const page = await widgets();
    expect(await fillDropdown(ctx(), page, { key: 'labelled', button: button(page, 'labelled'), value: 'Part time' }))
      .toMatchObject({ status: 'filled' });
    expect((await model(page))['labelled']).toBe('Part time');
  });

  it('reads the choices of a dropdown and a prompt without the placeholder, and closes them', async () => {
    const page = await widgets();
    expect(await dropdownOptions(ctx(), page, button(page, 'labelled'))).toEqual(['Full time', 'Part time']);
    expect(await button(page, 'labelled').getAttribute('aria-expanded')).toBe('false');
    expect(await promptOptions(ctx(), page, button(page, 'source'))).toEqual(['Job board', 'Company website', 'Other']);
    expect(await button(page, 'source').getAttribute('aria-expanded')).toBe('false');
    expect(await dropdownOptions(ctx(), page, button(page, 'empty'))).toEqual([]);
  });

  it('reports a dropdown that does not keep the choice', async () => {
    const page = await widgets('?stubborn=level');
    expect(await fillDropdown(ctx(), page, { key: 'level', button: button(page, 'level'), value: 'Doctorate' }))
      .toMatchObject({ status: 'mismatch', reason: 'read-back differs' });
  });

  it('fills a split date, a checkbox and a yes/no group', async () => {
    const page = await widgets();
    expect(await fillDate(ctx(), { key: 'from', container: field(page, 'from'), value: '2020-05' })).toMatchObject({ status: 'filled' });
    expect(await fillCheck(ctx(), { key: 'current', container: field(page, 'current'), value: true })).toMatchObject({ status: 'filled' });
    expect(await fillChoice(ctx(), { key: 'remote', container: field(page, 'remote'), value: true })).toMatchObject({ status: 'filled' });
    expect(await model(page)).toMatchObject({ from: '05/2020', current: true, remote: 'yes' });
    expect(await fillDate(ctx(), { key: 'from', container: field(page, 'from'), value: 'soon' })).toMatchObject({ status: 'skipped' });
  });
});
