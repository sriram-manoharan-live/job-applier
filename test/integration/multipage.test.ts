// [R47] The multi-page walker on every multi-page fixture: walked to review in dry-run with a
// screenshot per page, validation after Next, conditional pages, loops, the page cap, a session
// that ends mid-flow, ambiguous buttons, kill-and-resume, and final buttons never clicked.
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createActionGuard, GuardStop } from '../../src/browser/guard.ts';
import { detect } from '../../src/detect/index.ts';
import { loadDriver } from '../../src/drivers/registry.ts';
import { advanceQuestion, WalkStop } from '../../src/engine/walker/walker.ts';
import { run, type EngineDeps } from '../../src/engine/run.ts';
import { ensureHome } from '../../src/home/layout.ts';
import { normalizeQuestionKey, parseProfile, ProfileSchema } from '../../src/profile/index.ts';
import { applicationId, ApplicationStore } from '../../src/state/index.ts';
import type { AtsDriver, AtsTarget, RunContext, StepResult } from '../../src/types.ts';
import { multipageDriver } from '../fixtures/fake-driver/multipage.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { useFixtureServer } from '../support/use-fixture-server.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';

const server = useFixtureServer();
const { openFixture } = useFixtureBrowser(server);

const employer = { title: 'Staff role', company: 'Initech Example', start: '2020-01' };
const spaProfile = (overrides: Record<string, unknown> = {}) => syntheticProfile({
  dummy: true, experience: [employer], answers: { 'current visa type': 'H-1B' }, ...overrides,
});
const sponsored = { workAuthorization: { authorizedUS: true, requiresSponsorship: true } };

const guardFor = (driver: AtsDriver) =>
  createActionGuard({ mode: 'dry-run', logger: { warn: vi.fn() }, dangerousActions: driver.dangerousActions });

function context(page: Page, driver: AtsDriver, data = spaProfile()): RunContext {
  return {
    page, guard: guardFor(driver), mode: 'dry-run', appId: 'app',
    target: { ats: 'greenhouse', jobId: '1', applyUrl: page.url() }, profile: ProfileSchema.parse(data),
  };
}

async function drive(driver: AtsDriver, ctx: RunContext) {
  const results: StepResult[] = [];
  let error: unknown;
  try {
    for await (const result of driver.steps(ctx)) results.push(result);
  } catch (caught) {
    error = caught;
  }
  return { results, error };
}

const spa = async (query = '') => (await openFixture(`/multipage/spa.html${query}`)).page;
const clicks = (page: Page) => page.evaluate<string[]>('window.__fixture.clicks');
const steps = (results: StepResult[]) => results.map((result) => result.kind === 'blocked' ? 'blocked' : `${result.kind}:${result.step}`);
const posts = () => server().requests.filter((request) => request.method === 'POST' && request.path !== '/upload');

const contact = '1-platform-engineer-contact-details';
const authorization = '2-platform-engineer-work-authorization';
const sponsorship = '2-platform-engineer-sponsorship-details';
const experience = '3-platform-engineer-experience';
const review = '4-platform-engineer-review-your-application';

describe('[R47] the generic four-page SPA, driven directly', () => {
  it('walks every page to review, never clicking Submit', async () => {
    const page = await spa();
    const driver = multipageDriver();
    const { results, error } = await drive(driver, context(page, driver));
    expect(error).toBeUndefined();
    expect(steps(results)).toEqual([`filled:${contact}`, `filled:${authorization}`, `filled:${experience}`, `review:${review}`]);
    expect(results[0]).toMatchObject({ page: { index: 1, pages: [contact] } });
    expect(results[2]).toMatchObject({ page: { index: 3, pages: [contact, authorization, experience] } });
    expect(await clicks(page)).toEqual(['next', 'next', 'add', 'next']);
    expect(await page.locator('[data-review-summary]').innerText()).toBe('Employers: 1');
    expect(posts()).toEqual([]);
  });

  it('takes the conditional sponsorship page only when the answer calls for it', async () => {
    const page = await spa();
    const driver = multipageDriver();
    const { results } = await drive(driver, context(page, driver, spaProfile(sponsored)));
    expect(steps(results)).toEqual([
      `filled:${contact}`, `filled:${authorization}`, `filled:${sponsorship}`, `filled:${experience}`, `review:${review}`,
    ]);
    expect(results[2]).toMatchObject({ fields: [{ key: 'visaType', status: 'filled' }] });
  });

  it('asks for what a conditional page needs and the profile lacks', async () => {
    const page = await spa();
    const driver = multipageDriver();
    const { results } = await drive(driver, context(page, driver, spaProfile({ ...sponsored, answers: {} })));
    expect(results.at(-1)).toEqual({
      kind: 'needs-input', step: sponsorship,
      questions: [{ key: 'Current visa type', label: 'Current visa type', type: 'text', required: true }],
    });
  });

  it('walks German buttons and step indicators (Weiter, Schritt N von M)', async () => {
    const page = await spa('?lang=de');
    const driver = multipageDriver();
    const { results, error } = await drive(driver, context(page, driver));
    expect(error).toBeUndefined();
    expect(results.at(-1)).toEqual({ kind: 'review', step: review });
    expect(await clicks(page)).not.toContain('submit');
  });

  it('fixes a validation error after Next by filling the page again', async () => {
    const page = await spa('?inject=2');
    const driver = multipageDriver();
    const { results } = await drive(driver, context(page, driver));
    expect(steps(results)).toEqual([
      `filled:${contact}`, `filled:${authorization}`, `filled:${authorization}`, `filled:${experience}`, `review:${review}`,
    ]);
    expect(await clicks(page)).toEqual(['next', 'next', 'next', 'add', 'next']);
  });

  it('asks about an error it cannot fix, naming the field, and clicks no more', async () => {
    const page = await spa('?reject=2');
    const driver = multipageDriver();
    const { results, error } = await drive(driver, context(page, driver));
    expect(error).toBeUndefined();
    expect(results.at(-2)).toMatchObject({
      kind: 'filled', step: authorization,
      fields: [{ key: 'sponsorship', status: 'mismatch', reason: 'validation error', label: 'This answer was not accepted' }, { key: 'notes' }],
    });
    expect(results.at(-1)).toEqual({
      kind: 'needs-input', step: authorization, questions: [{
        key: 'sponsorship', type: 'text', required: true,
        label: 'Will you require visa sponsorship?: This answer was not accepted',
      }],
    });
    expect(await clicks(page)).toEqual(['next', 'next', 'next']);
  });

  it('goes back to the page a later error names, fixes it there and returns', async () => {
    const page = await spa('?backfix=1');
    const driver = multipageDriver();
    const { results, error } = await drive(driver, context(page, driver));
    expect(error).toBeUndefined();
    expect(await clicks(page)).toEqual(['next', 'next', 'add', 'next', 'back', 'back', 'next', 'next', 'next']);
    expect(driver.fills).toEqual([contact, authorization, experience, contact, authorization, experience]);
    expect(results.at(-1)).toEqual({ kind: 'review', step: review });
    expect(await page.locator('[data-review-summary]').innerText()).toBe('Employers: 1');
  });

  it('stops with a question when the way forward is ambiguous, clicking nothing', async () => {
    const page = await spa('?ambiguous=1');
    const driver = multipageDriver();
    const { results } = await drive(driver, context(page, driver));
    expect(results.at(-1)).toEqual({
      kind: 'needs-input', step: contact, questions: [{
        key: advanceQuestion(1), label: advanceQuestion(1), type: 'select',
        options: ['Next', 'Continue to partner site'], required: true,
      }],
    });
    expect(await clicks(page)).toEqual([]);
  });

  it("goes on with the candidate's pick of the button once it is answered", async () => {
    const page = await spa('?ambiguous=1');
    const driver = multipageDriver();
    const answers = { [normalizeQuestionKey(advanceQuestion(1))]: 'Next', 'current visa type': 'H-1B' };
    const { results } = await drive(driver, context(page, driver, spaProfile({ answers })));
    expect(results.at(-1)).toEqual({ kind: 'review', step: review });
    expect(await clicks(page)).not.toContain('partner');
  });

  it('tries Next once more on a page that does not move, then stops', async () => {
    const page = await spa('?loop=2');
    const driver = multipageDriver(800);
    const { results, error } = await drive(driver, context(page, driver));
    expect(error).toBeInstanceOf(WalkStop);
    expect((error as Error).message).toBe(`Fixture stayed on page ${authorization} after Next twice, with no error shown: "Next" did not change the page`);
    expect(steps(results)).toEqual([`filled:${contact}`, `filled:${authorization}`]);
    expect(await clicks(page)).toEqual(['next', 'next', 'next']);
  });

  it('stops cleanly after 25 pages', async () => {
    const page = await spa('?pages=30');
    const driver = multipageDriver();
    const { results, error } = await drive(driver, context(page, driver));
    expect(error).toBeInstanceOf(WalkStop);
    expect((error as Error).message).toMatch(/^Fixture: more than 25 pages in one application; stopped at 26-/);
    expect(results.filter((result) => result.kind === 'filled')).toHaveLength(25);
    expect(await clicks(page)).toHaveLength(25);
  });

  it('pauses when the session ends mid-flow, asking for a sign-in', async () => {
    const page = await spa('?expire=2');
    const driver = multipageDriver();
    const { results } = await drive(driver, context(page, driver));
    expect(results.at(-1)).toEqual({
      kind: 'blocked', reason: 'login-required',
      detail: `Fixture signed you out after page ${authorization}. Sign in again in the browser, then run apply resume.`,
    });
  });

  it('has the guard refuse the final button on the review page', async () => {
    const page = await spa();
    const driver = multipageDriver();
    await drive(driver, context(page, driver));
    await expect(guardFor(driver)(page.getByRole('button', { name: 'Submit application' }), { kind: 'click' }))
      .rejects.toBeInstanceOf(GuardStop);
    expect(await clicks(page)).not.toContain('submit');
  });
});

// Each case launches the real browser once or twice: as slow as the resume tests elsewhere.
describe('[R47] through the engine', { timeout: 180_000 }, () => {
  let home: string;
  const profilePath = () => path.join(home, 'profile.json');
  beforeEach(async () => {
    home = await mkdtemp(path.join(tmpdir(), 'ja-multipage-'));
    vi.stubEnv('JOB_APPLIER_HOME', home);
    await writeFile(path.join(home, 'resume.pdf'), '%PDF-1.4 fake', { mode: 0o600 });
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  });

  const target = (applyUrl: string, ats: AtsTarget['ats'] = 'greenhouse'): AtsTarget => ({ ats, jobId: 'J1', applyUrl, tenant: 'acme' });

  function deps(applyUrl: string, driver: AtsDriver | undefined, ats: AtsTarget['ats'] = 'greenhouse'): Partial<EngineDeps> {
    return {
      resolve: async () => target(applyUrl, ats),
      getJobHints: async () => ({ open: 'unknown', expectedQuestions: [] }),
      detect: driver ? async (page) => ({ kind: 'detected', ats, via: 'page', frame: page.mainFrame() }) : detect,
      loadDriver: async (name) => driver ?? await loadDriver(name),
      acquireLock: async () => async () => undefined,
    };
  }

  const apply = (applyUrl: string, driver: AtsDriver | undefined, data: Record<string, unknown>, resume = false, ats: AtsTarget['ats'] = 'greenhouse') =>
    run('https://x.example.com/', { until: 'review', mode: 'dry-run', headless: true, profile: parseProfile(data, profilePath()), resume },
      deps(applyUrl, driver, ats));

  const stored = async (ats: AtsTarget['ats'] = 'greenhouse') =>
    (await new ApplicationStore(await ensureHome(home)).load(applicationId({ ats, jobId: 'J1' })))!;
  const shots = async (ats: AtsTarget['ats'] = 'greenhouse') =>
    (await readdir(path.join(home, 'applications', applicationId({ ats, jobId: 'J1' }), 'screenshots'))).sort();

  it('walks the SPA to review with a screenshot per page and the pages in state', async () => {
    const outcome = await apply(server().url('/multipage/spa.html'), multipageDriver(), spaProfile(sponsored));
    expect(outcome).toMatchObject({ kind: 'review', step: 'review' });
    expect(await shots()).toEqual([
      `01-${contact}.png`, `02-${authorization}.png`, `03-${sponsorship}.png`, `04-${experience}.png`, '05-review.png',
    ]);
    expect(await stored()).toMatchObject({
      completedSteps: [contact, authorization, sponsorship, experience],
      walker: { pageIndex: 4, pages: [contact, authorization, sponsorship, experience] },
    });
    expect(posts()).toEqual([]);
  });

  /** A driver that dies right after page 2 is saved, like a killed process; and records what it was told. */
  function killedAfter(index: number, seen: RunContext['resume'][], summaries: string[], walked: string[]): AtsDriver {
    const inner = multipageDriver();
    return {
      ...inner,
      async* steps(ctx) {
        seen.push(ctx.resume);
        for await (const result of inner.steps(ctx)) {
          // The engine stops reading at review, so the page is read before it is told.
          if (result.kind === 'review') summaries.push(await ctx.page.locator('[data-review-summary]').innerText());
          walked.push(...(result.kind === 'filled' && ctx.resume ? [result.step] : []));
          yield result;
          if (result.kind === 'filled' && result.page?.index === index && !ctx.resume) throw new Error('killed');
        }
      },
    };
  }

  it.each([
    ['restarts at page 1: re-walks the filled pages, verifying them', '', [contact, authorization, experience]],
    ['kept the draft: continues at page 3', '?draft=1', [experience]],
  ])('resumes a killed run when the ATS %s, with no duplicated entries', async (_name, query, expected) => {
    const seen: RunContext['resume'][] = [];
    const summaries: string[] = [];
    const walked: string[] = [];
    const url = server().url(`/multipage/spa.html${query}`);
    const first = await apply(url, killedAfter(3, seen, summaries, walked), spaProfile());
    expect(first).toMatchObject({ kind: 'error', message: 'killed' });
    expect(await stored()).toMatchObject({ completedSteps: [contact, authorization, experience], walker: { pageIndex: 3 } });

    const driver = killedAfter(3, seen, summaries, walked);
    const resumed = await apply(url, driver, spaProfile(), true);
    expect(resumed).toMatchObject({ kind: 'review' });
    expect(seen[1]).toEqual({
      step: `after:${experience}`, completedSteps: [contact, authorization, experience],
      pages: [contact, authorization, experience], pageIndex: 3,
    });
    // A restarted ATS is walked again from page 1; a kept draft is not. Either way, one employer.
    expect(summaries).toEqual(['Employers: 1']);
    expect((await stored()).completedSteps).toEqual([contact, authorization, experience]);
    expect(walked).toEqual(expected);
  });

  it('walks the Jobvite multi-step form to review, a screenshot per step, never sending', async () => {
    const outcome = await apply(server().url('/multipage/jobvite.html'), undefined, syntheticProfile({
      dummy: true, resume: 'resume.pdf',
      address: { line1: 'Suite 9', city: 'Springfield', state: 'New York', postalCode: '10001', country: 'Canada' },
      links: { linkedin: 'https://linkedin.example.com/in/zq', website: 'https://zq.example.com' },
      answers: { 'why do you want to work here': 'The robots.', 'i agree to receive text messages': true },
    }), false, 'jobvite');
    expect(outcome).toMatchObject({ kind: 'review', step: 'review' });
    const state = await stored('jobvite');
    expect(state.walker?.pages).toEqual([
      '1-automation-engineer-personal-information', '2-automation-engineer-questions', '3-automation-engineer-voluntary-self-identification',
    ]);
    expect(state.fields.filter((field) => field.status !== 'filled').map((field) => field.key)).toEqual(['cover letter']);
    expect((await shots('jobvite')).length).toBeGreaterThanOrEqual(4);
    expect(posts()).toEqual([]);
  });

  const titles: Record<string, string> = {
    1: 'your-details', 2: 'additional-questions', sponsor: 'sponsorship-details', 3: 'voluntary-self-identification',
  };
  it.each([
    ['without', {}, ['1', '2', '3']],
    ['with', { workAuthorization: { authorizedUS: true, requiresSponsorship: true } }, ['1', '2', 'sponsor', '3']],
  ])('walks the Greenhouse form with an extra questions page %s the sponsorship page', async (_name, overrides, visited) => {
    const outcome = await apply(server().url('/multipage/greenhouse.html'), undefined, syntheticProfile({
      dummy: true, person: { firstName: 'Zebulon', lastName: 'Quillfeather' }, location: 'Shelbyville, Exampleland', resume: 'resume.pdf',
      answers: { 'why do you want to work here': 'Synthetic enthusiasm.', 'which visa do you hold': 'H-1B' }, ...overrides,
    }));
    expect(outcome).toMatchObject({ kind: 'review', step: 'review' });
    const state = await stored();
    expect(state.walker?.pages).toEqual(visited.map((page) => `apply-example-role-${titles[page]}`));
    expect(state.fields.find((field) => field.key === 'which visa do you hold')?.status ?? 'absent')
      .toBe(visited.includes('sponsor') ? 'filled' : 'absent');
    // At least one screenshot per page walked, and the review's.
    expect((await shots()).length).toBeGreaterThanOrEqual(visited.length + 1);
    expect(posts()).toEqual([]);
  });

  const workdayProfile = (country: string) => syntheticProfile({
    dummy: true, phoneType: 'Mobile', voluntary: { gender: 'Decline', race: 'Decline', hispanicLatino: 'Decline', veteran: 'Decline', disability: 'Decline' },
    address: { line1: 'Building 1', city: 'Springfield', state: 'NY', postalCode: '00000', country },
    answers: {
      [normalizeQuestionKey('How Did You Hear About Us?')]: 'Job board',
      [normalizeQuestionKey('Have you previously worked for this company?')]: false,
      [normalizeQuestionKey('Are you at least 18 years of age?')]: true,
      [normalizeQuestionKey('When could you start?')]: 'Immediately',
      [normalizeQuestionKey('I have read and agree to the terms and conditions')]: true,
    },
  });

  it.each([
    ['shows', 'United States', ['account', 'my-information', 'my-experience', 'application-questions', 'voluntary-disclosures', 'self-identify']],
    ['skips', 'Canada', ['account', 'my-information', 'my-experience', 'application-questions', 'voluntary-disclosures']],
  ])('walks the 7-step Workday flow from guest apply to review; it %s the conditional page', async (_name, country, pages) => {
    const outcome = await apply(server().url('/workday/apply.html?step=account&guest=1&conditional=1'), undefined,
      workdayProfile(country), false, 'workday');
    expect(outcome).toMatchObject({ kind: 'review', step: 'review' });
    expect(await shots('workday')).toEqual([...pages.map((name, at) => `${String(at + 1).padStart(2, '0')}-${name}.png`),
      `${String(pages.length + 1).padStart(2, '0')}-review.png`]);
    expect((await stored('workday')).walker).toEqual({ pageIndex: pages.length, pages });
  });

  it('pauses a Workday run whose session ends mid-flow', async () => {
    const outcome = await apply(server().url('/workday/apply.html?step=account&guest=1&expire=my-information'), undefined,
      workdayProfile('United States'), false, 'workday');
    expect(outcome).toMatchObject({ kind: 'blocked', blocked: { reason: 'login-required' } });
  });
});
