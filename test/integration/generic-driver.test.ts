// [R48] The conservative generic driver on unfamiliar portals: three fixture forms (single-page,
// multi-page, cross-origin iframe) walked to review filling only high-confidence fields, an ambiguous
// field that stops the walk, an account wall, a page without an application and a page with two.
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Frame, Page } from 'playwright';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createActionGuard, GuardStop } from '../../src/browser/guard.ts';
import { detect } from '../../src/detect/index.ts';
import { findApplicationFrame } from '../../src/drivers/generic/index.ts';
import { loadDriver } from '../../src/drivers/registry.ts';
import { run, type EngineDeps } from '../../src/engine/run.ts';
import { ensureHome } from '../../src/home/layout.ts';
import { normalizeQuestionKey, parseProfile, ProfileSchema } from '../../src/profile/index.ts';
import { applicationId, ApplicationStore } from '../../src/state/index.ts';
import type { AtsDriver, AtsTarget, FieldStatus, RunContext, StepResult } from '../../src/types.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { useFixtureServer } from '../support/use-fixture-server.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';

const server = useFixtureServer();
const { openFixture } = useFixtureBrowser(server);

const why = 'Why do you want to join us?';
const candidate = (overrides: Record<string, unknown> = {}) =>
  syntheticProfile({ dummy: true, answers: { [normalizeQuestionKey(why)]: 'Synthetic curiosity.' }, ...overrides });

const generic = async () => (await loadDriver('generic'))!;

function context(page: Page, driver: AtsDriver, frame?: Frame, data = candidate()): RunContext {
  return {
    page, ...(frame && { frame }), mode: 'dry-run', appId: 'app',
    guard: createActionGuard({ mode: 'dry-run', logger: { warn: vi.fn() }, dangerousActions: driver.dangerousActions }),
    target: { ats: 'generic', jobId: 'g-1', applyUrl: page.url() }, profile: ProfileSchema.parse(data),
  };
}

async function drive(driver: AtsDriver, ctx: RunContext) {
  const results: StepResult[] = [];
  for await (const result of driver.steps(ctx)) results.push(result);
  return results;
}

const fields = (results: StepResult[]): FieldStatus[] =>
  results.flatMap((result) => result.kind === 'filled' ? result.fields : []);
const byLabel = (results: StepResult[]) =>
  Object.fromEntries(fields(results).map(({ label, key, status, reason }) => [label ?? key, reason ? `${status}: ${reason}` : status]));
const clicks = (root: Page | Frame) => root.evaluate<string[]>('window.__fixture.clicks');
const posts = () => server().requests.filter((request) => request.method === 'POST');

describe('[R48] the generic driver on unfamiliar forms', () => {
  it('is a registered driver that no URL selects', async () => {
    const driver = await generic();
    expect(driver.ats).toBe('generic');
    expect(driver.matches(new URL('https://careers.example.com/apply'))).toBe(false);
    expect(driver.submitApplication).toBeUndefined();
  });

  it('fills only the high-confidence fields of a single-page form and stops at review', async () => {
    const { page } = await openFixture('/unfamiliar/single.html');
    const driver = await generic();
    expect(await driver.confirm(page)).toBe(true);
    const results = await drive(driver, context(page, driver));
    expect(results.at(-1)).toEqual({ kind: 'review', step: 'review' });
    expect(byLabel(results)).toEqual({
      'First name': 'filled',
      'Last name': 'filled',
      Email: 'filled',
      'Phone number': 'filled',
      Country: 'skipped: no answer',
      'Are you authorized to work in the United States?': 'filled',
      'Earliest start date': 'skipped: custom control',
      'Primary skill': 'skipped: custom control',
      'Referral code': 'skipped: no answer',
      Resume: 'skipped: no answer',
      // Sentence-style, it still maps to the profile's sponsorship answer (SRI-128).
      'I need visa sponsorship': 'filled',
      'I agree to the example terms': 'skipped: no answer',
    });
    expect(await page.locator('#fname').inputValue()).toBe('Taylor');
    expect(await page.locator('#mail').inputValue()).toBe('taylor@example.com');
    expect(await page.getByRole('radio', { name: 'Yes' }).isChecked()).toBe(true);
    // Left blank, never guessed: nothing typed into what the kit cannot be sure of.
    expect(await page.locator('#ref').inputValue()).toBe('');
    expect(await page.locator('#terms').isChecked()).toBe(false);
    // The page ticked it in advance; the profile needs no sponsorship, so it is cleared.
    expect(await page.locator('#sponsor').isChecked()).toBe(false);
    expect(await clicks(page)).toEqual([]);
    expect(posts()).toEqual([]);
  });

  it('walks a multi-page form to its review page, page by page', async () => {
    const { page } = await openFixture('/unfamiliar/multi.html');
    const driver = await generic();
    const results = await drive(driver, context(page, driver));
    expect(results.map((result) => `${result.kind}:${'step' in result ? result.step : ''}`)).toEqual([
      'filled:1-quillfeather-robotics-about-you', 'filled:2-quillfeather-robotics-eligibility',
      'filled:3-quillfeather-robotics-motivation', 'review:4-quillfeather-robotics-review',
    ]);
    expect(byLabel(results)).toEqual({
      'Given name': 'filled', 'Family name': 'filled', 'E-mail address': 'filled',
      'Are you authorized to work in the United States?': 'filled',
      'LinkedIn profile': 'skipped: no answer',
      [why]: 'filled',
      'Salary expectation': 'skipped: no answer',
    });
    expect(await page.evaluate('window.__fixture.model')).toMatchObject({ given: 'Taylor', auth: 'y', why: 'Synthetic curiosity.' });
    expect(await clicks(page)).toEqual(['next', 'next', 'next']);
    expect(posts()).toEqual([]);
  });

  it('fills a form inside a cross-origin frame', async () => {
    const { page } = await openFixture('/unfamiliar/iframe.html');
    await page.frameLocator('#portal').locator('#email').waitFor();
    const driver = await generic();
    const form = await findApplicationFrame(page);
    expect(form.kind).toBe('one');
    const frame = (form as { frame: Frame }).frame;
    expect(frame).not.toBe(page.mainFrame());
    const results = await drive(driver, context(page, driver, frame));
    expect(results.at(-1)).toEqual({ kind: 'review', step: 'review' });
    expect(byLabel(results)).toEqual({
      'First name': 'filled', 'Last name': 'filled', 'Email address': 'filled', 'How did you hear about us?': 'skipped: no answer',
      'field-5': 'skipped: no label',
    });
    expect(await frame.locator('#nickname').inputValue()).toBe('');
    expect(await frame.locator('#last').inputValue()).toBe('Example');
    expect(await clicks(frame)).toEqual([]);
    expect(posts()).toEqual([]);
  });

  it('stops at review on an ambiguous required field, leaving it blank and clicking nothing', async () => {
    const { page } = await openFixture('/unfamiliar/ambiguous.html');
    const driver = await generic();
    const results = await drive(driver, context(page, driver));
    expect(results.at(-1)).toEqual({ kind: 'review', step: '1-brightmoor-logistics' });
    expect(byLabel(results)).toEqual({
      'First name': 'filled', Email: 'filled', Phone: 'mismatch: label used by more than one field: fill it yourself',
    });
    expect(await page.locator('#home').inputValue()).toBe('');
    expect(await page.locator('#work').inputValue()).toBe('');
    expect(await clicks(page)).toEqual([]);
  });

  it('asks for a required answer the profile does not have, on the page that needs it', async () => {
    const { page } = await openFixture('/unfamiliar/multi.html?ask=1');
    const driver = await generic();
    const results = await drive(driver, context(page, driver));
    expect(results.at(-1)).toEqual({
      kind: 'needs-input', step: '3-quillfeather-robotics-motivation',
      questions: [{ key: 'Notice period', label: 'Notice period', type: 'text', required: true }],
    });
    expect(await clicks(page)).toEqual(['next', 'next']);
  });

  it('stops at an account wall before typing anything, mid-flow too', async () => {
    const driver = await generic();
    const { page } = await openFixture('/unfamiliar/wall.html');
    expect(await drive(driver, context(page, driver))).toEqual([{
      kind: 'blocked', reason: 'account-required', detail: expect.stringContaining('sign in or create an account'),
    }]);
    expect(await page.locator('#email').inputValue()).toBe('');
    const { page: flow } = await openFixture('/unfamiliar/multi.html?wall=2');
    const results = await drive(driver, context(flow, driver));
    expect(results.map((result) => result.kind)).toEqual(['filled', 'blocked']);
    expect(await flow.locator('#user').inputValue()).toBe('');
  });

  it('has the guard refuse every final, sign-in and sign-up control', async () => {
    const driver = await generic();
    const guard = context((await openFixture('/unfamiliar/wall.html')).page, driver).guard;
    const { page } = await openFixture('/unfamiliar/wall.html');
    for (const name of ['Sign in', 'Create an account']) {
      await expect(guard(page.getByRole('button', { name }), { kind: 'click' })).rejects.toBeInstanceOf(GuardStop);
    }
    const { page: single } = await openFixture('/unfamiliar/single.html');
    await expect(guard(single.getByRole('button', { name: 'Submit application' }), { kind: 'click' })).rejects.toBeInstanceOf(GuardStop);
    expect(await clicks(single)).toEqual([]);
  });

  it('finds no application on a page with one field, and two on a page with two forms', async () => {
    expect(await findApplicationFrame((await openFixture('/unfamiliar/not-a-form.html')).page)).toEqual({ kind: 'none' });
    const { page } = await openFixture('/unfamiliar/two-forms.html');
    await page.frameLocator('iframe').locator('#email').waitFor();
    expect(await findApplicationFrame(page)).toEqual({ kind: 'many', count: 2 });
    expect(await (await generic()).confirm(page)).toBe(false);
  });
});

// Each case launches the real browser: as slow as the other engine tests.
describe('[R48] through the engine', { timeout: 180_000 }, () => {
  let home: string;
  beforeEach(async () => {
    home = await mkdtemp(path.join(tmpdir(), 'ja-generic-'));
    vi.stubEnv('JOB_APPLIER_HOME', home);
    await writeFile(path.join(home, 'resume.pdf'), '%PDF-1.4 fake', { mode: 0o600 });
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  });

  const target = (pathname: string): AtsTarget => ({ ats: 'generic', jobId: 'g-fixture', applyUrl: server().url(pathname) });
  const deps = (pathname: string): Partial<EngineDeps> => ({
    resolve: async () => target(pathname),
    getJobHints: async () => ({ open: 'unknown', expectedQuestions: [] }),
    // The fixture pages hold no ATS: detection gives up quickly and the generic driver decides.
    detect: (page, options) => detect(page, { ...options, timeoutMs: 1_000 }),
    acquireLock: async () => async () => undefined,
  });
  const apply = async (pathname: string, until: 'review' | 'detect' = 'review') => {
    await writeFile(path.join(home, 'profile.json'), JSON.stringify(candidate()), { mode: 0o600 });
    return run('https://careers.example.com/apply', {
      until, mode: 'dry-run', headless: true, profile: parseProfile(candidate(), path.join(home, 'profile.json')),
    }, deps(pathname));
  };
  const appId = applicationId({ ats: 'generic', jobId: 'g-fixture' });
  const shots = async () => (await readdir(path.join(home, 'applications', appId, 'screenshots'))).sort();
  const stored = async () => (await new ApplicationStore(await ensureHome(home)).load(appId))!;

  it.each([
    ['single-page', '/unfamiliar/single.html', ['01-apply-data-engineer.png', '02-review.png']],
    ['multi-page', '/unfamiliar/multi.html', [
      '01-1-quillfeather-robotics-about-you.png', '02-2-quillfeather-robotics-eligibility.png', '03-3-quillfeather-robotics-motivation.png', '04-review.png',
    ]],
    ['iframe', '/unfamiliar/iframe.html', ['01-iframe-form.png', '02-review.png']],
  ])('walks the %s form to review, reporting what it filled and left blank', async (_name, pathname, screenshots) => {
    const outcome = await apply(pathname);
    expect(outcome).toMatchObject({ kind: 'review', step: 'review' });
    expect(outcome.message).toMatch(/First name: filled|Given name: filled/);
    expect(outcome.message).toMatch(/: skipped/);
    expect(await shots()).toEqual(screenshots);
    expect((await stored()).ats).toBe('generic');
    expect(posts()).toEqual([]);
  });

  it('waits for the content of a hash-routed page that redraws after its address changed', async () => {
    // The address moves at once and the page redraws 600 ms later: the walk must not read the old page as the new one.
    const outcome = await apply('/unfamiliar/multi.html?lag=600');
    expect(outcome).toMatchObject({ kind: 'review', step: 'review' });
    expect(await shots()).toEqual([
      '01-1-quillfeather-robotics-about-you.png', '02-2-quillfeather-robotics-eligibility.png', '03-3-quillfeather-robotics-motivation.png', '04-review.png',
    ]);
  });

  it('stops at an account wall, before the driver types anything', async () => {
    // The engine's own sign-in check sees this wall first; the driver's is the mid-flow one.
    expect(await apply('/unfamiliar/wall.html')).toMatchObject({ kind: 'blocked', step: 'open', blocked: { reason: 'login-required' } });
    expect(await apply('/unfamiliar/multi.html?wall=2')).toMatchObject({ kind: 'blocked', blocked: { reason: 'account-required' } });
  });

  it('stays unsupported on a page without an application, or with more than one', async () => {
    expect(await apply('/unfamiliar/not-a-form.html')).toMatchObject({ kind: 'unsupported', step: 'detect' });
    const many = await apply('/unfamiliar/two-forms.html');
    expect(many).toMatchObject({ kind: 'unsupported', message: expect.stringContaining('2 forms') });
  });

  it('reports the generic driver for detection only', async () => {
    expect(await apply('/unfamiliar/single.html', 'detect')).toMatchObject({ kind: 'review', step: 'detect', message: expect.stringContaining('generic driver') });
  });
});
