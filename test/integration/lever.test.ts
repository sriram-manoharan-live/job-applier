// [R49] The Lever driver on its fixtures: the single-page apply form, the multi-page and
// validation-after-Next variants, the embedded form in a cross-origin frame, an account wall, a visible
// hCaptcha and the dangerous controls the guard refuses. All dry-run: nothing is submitted.
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Frame, Page } from 'playwright';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createActionGuard, GuardStop } from '../../src/browser/guard.ts';
import { detect } from '../../src/detect/index.ts';
import { loadDriver } from '../../src/drivers/registry.ts';
import { run, type EngineDeps } from '../../src/engine/run.ts';
import { ensureHome } from '../../src/home/layout.ts';
import { parseProfile, ProfileSchema } from '../../src/profile/index.ts';
import { applicationId, ApplicationStore } from '../../src/state/index.ts';
import type { AtsDriver, AtsTarget, FieldStatus, RunContext, StepResult } from '../../src/types.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { useFixtureServer } from '../support/use-fixture-server.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';

const server = useFixtureServer();
const { openFixture } = useFixtureBrowser(server);

const employer = { title: 'Support Engineer', company: 'Initech Example', start: '2020-01' };
const why = 'Why do you want to join us?';
const candidate = (overrides: Record<string, unknown> = {}) => syntheticProfile({
  dummy: true, experience: [employer], location: 'Springfield, IL',
  links: { linkedin: 'https://linkedin.example/in/taylor', github: 'https://github.example/taylor' },
  answers: { 'why do you want to join us': 'Synthetic curiosity.' }, ...overrides,
});

const lever = async () => (await loadDriver('lever'))!;

function context(page: Page, driver: AtsDriver, frame?: Frame, data = candidate()): RunContext {
  return {
    page, ...(frame && { frame }), mode: 'dry-run', appId: 'app',
    guard: createActionGuard({ mode: 'dry-run', logger: { warn: vi.fn() }, dangerousActions: driver.dangerousActions }),
    target: { ats: 'lever', boardToken: 'quillfeather', jobId: '11111111-2222-4333-8444-555555555555', applyUrl: page.url() },
    profile: ProfileSchema.parse(data),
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
const posts = () => server().requests.filter((request) => request.method === 'POST' && request.path !== '/upload');

describe('[R49] the Lever driver on its fixtures', () => {
  it('is a registered kit driver that selects Lever postings by URL', async () => {
    const driver = await lever();
    expect(driver.ats).toBe('lever');
    expect(driver.matches(new URL('https://jobs.lever.co/acme/58db3f8e-b108-47d1-9e6e-87a1712497cd/apply'))).toBe(true);
    expect(driver.matches(new URL('https://example.com/acme/58db3f8e-b108-47d1-9e6e-87a1712497cd'))).toBe(false);
    expect(driver.submitApplication).toBeTypeOf('function');
    expect(driver.verificationSenders).toEqual(['no-reply@lever.example', 'no-reply@hire.lever.example']);
  });

  it('fills the single-page form from the profile and stops at review without submitting', async () => {
    const { page } = await openFixture('/lever/apply.html');
    const driver = await lever();
    expect(await driver.confirm(page)).toBe(true);
    const results = await drive(driver, context(page, driver));
    expect(results.at(-1)).toMatchObject({ kind: 'review' });
    expect(byLabel(results)).toMatchObject({
      'Full name': 'filled', Email: 'filled', Phone: 'filled', 'Current location': 'filled', 'Current company': 'filled',
      'LinkedIn URL': 'filled', 'Github URL': 'filled', 'Other Website URL': 'skipped: no answer',
      'Are you eligible to work in the United States?': 'filled', [why]: 'filled',
      Gender: 'filled', 'Veteran status': 'filled',
    });
    expect(await page.locator('[name=name]').inputValue()).toBe('Taylor Example');
    expect(await page.locator('[name=email]').inputValue()).toBe('taylor@example.com');
    expect(await page.locator('[name=org]').inputValue()).toBe('Initech Example');
    expect(await page.locator('[name="urls[LinkedIn]"]').inputValue()).toBe('https://linkedin.example/in/taylor');
    // Consent and the optional pronouns are the candidate's call (R49): left blank, never ticked.
    expect(await page.locator('[name="consent[marketing]"]').isChecked()).toBe(false);
    expect(await page.locator('[name=pronouns]:checked').count()).toBe(0);
    expect(await clicks(page)).toEqual([]);
    expect(posts()).toEqual([]);
  });

  it('asks for a required question the profile cannot answer', async () => {
    const { page } = await openFixture('/lever/apply.html?ask=1');
    const driver = await lever();
    const results = await drive(driver, context(page, driver));
    expect(results.at(-1)).toMatchObject({
      kind: 'needs-input', questions: [{ key: 'Notice period', label: 'Notice period', required: true }],
    });
    expect(await clicks(page)).toEqual([]);
  });

  it('walks the multi-page variant to review, clicking Next but never Submit', async () => {
    const { page } = await openFixture('/lever/multi.html');
    const driver = await lever();
    const results = await drive(driver, context(page, driver));
    expect(results.at(-1)).toMatchObject({ kind: 'review' });
    expect(byLabel(results)).toMatchObject({
      'Full name': 'filled', Email: 'filled', Phone: 'filled', 'Current company': 'filled',
      'LinkedIn URL': 'filled', 'Are you eligible to work in the United States?': 'filled', 'Referral email': 'skipped: no answer',
    });
    expect(await clicks(page)).toEqual(['next', 'next']);
    expect(posts()).toEqual([]);
  });

  it('retries a page once after a validation error shown after Next, then reaches review without submitting', async () => {
    const { page } = await openFixture('/lever/multi.html?validate=1');
    const driver = await lever();
    const results = await drive(driver, context(page, driver));
    expect(results.at(-1)).toMatchObject({ kind: 'review' });
    // The page with the error is filled again after the error, as the walker does once per page.
    expect(results.filter((result) => result.kind === 'filled' && result.step === '2-links-and-questions')).toHaveLength(2);
    // Next (page 1), Next (rejected), Next (accepted): Submit is never clicked.
    expect(await clicks(page)).toEqual(['next', 'next', 'next']);
    expect(posts()).toEqual([]);
  });

  it('fills the form of an embedded Lever frame on a company page', async () => {
    const { page } = await openFixture('/lever/embed.html');
    await page.frameLocator('#portal').locator('[name=email]').waitFor();
    const result = await detect(page, { timeoutMs: 3_000 });
    expect(result).toMatchObject({ kind: 'detected', ats: 'lever', via: 'frame' });
    const frame = (result as { frame: Frame }).frame;
    expect(frame).not.toBe(page.mainFrame());
    const driver = await lever();
    const results = await drive(driver, context(page, driver, frame));
    expect(results.at(-1)).toMatchObject({ kind: 'review' });
    expect(await frame.locator('[name=name]').inputValue()).toBe('Taylor Example');
    expect(await clicks(frame)).toEqual([]);
  });

  it('stops at an account wall before typing anything', async () => {
    const { page } = await openFixture('/lever/apply.html?wall=1');
    const driver = await lever();
    expect(await drive(driver, context(page, driver))).toEqual([{
      kind: 'blocked', reason: 'account-required', detail: expect.stringContaining('sign in or create an account'),
    }]);
    expect(await page.locator('[name=name]').inputValue()).toBe('');
  });

  it('has the guard refuse Submit application and the hidden real submit, in dry-run', async () => {
    const { page } = await openFixture('/lever/apply.html');
    const driver = await lever();
    const { guard } = context(page, driver);
    await expect(guard(page.getByRole('button', { name: 'Submit application' }), { kind: 'click' })).rejects.toBeInstanceOf(GuardStop);
    await expect(guard(page.locator('#hcaptchaSubmitBtn'), { kind: 'click' })).rejects.toBeInstanceOf(GuardStop);
    expect(await clicks(page)).toEqual([]);
    expect(posts()).toEqual([]);
  });
});

// Each case launches the real browser: as slow as the other engine tests.
describe('[R49] Lever through the engine', { timeout: 180_000 }, () => {
  let home: string;
  beforeEach(async () => {
    home = await mkdtemp(path.join(tmpdir(), 'ja-lever-'));
    vi.stubEnv('JOB_APPLIER_HOME', home);
    await writeFile(path.join(home, 'resume.pdf'), '%PDF-1.4 fake', { mode: 0o600 });
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  });

  const jobId = '11111111-2222-4333-8444-555555555555';
  const target = (pathname: string): AtsTarget =>
    ({ ats: 'lever', boardToken: 'quillfeather', jobId, applyUrl: server().url(pathname) });
  const deps = (pathname: string): Partial<EngineDeps> => ({
    resolve: async () => target(pathname),
    getJobHints: async () => ({ open: true, expectedQuestions: [] }),
    detect: (page, options) => detect(page, { ...options, timeoutMs: 2_000 }),
    acquireLock: async () => async () => undefined,
  });
  const apply = async (pathname: string) => {
    await writeFile(path.join(home, 'profile.json'), JSON.stringify(candidate()), { mode: 0o600 });
    return run('https://jobs.lever.co/quillfeather/' + jobId, {
      until: 'review', mode: 'dry-run', headless: true, profile: parseProfile(candidate(), path.join(home, 'profile.json')),
    }, deps(pathname));
  };
  const appId = applicationId({ ats: 'lever', jobId });
  const shots = async () => (await readdir(path.join(home, 'applications', appId, 'screenshots'))).sort();
  const stored = async () => (await new ApplicationStore(await ensureHome(home)).load(appId))!;

  it.each([
    ['single-page', '/lever/apply.html'],
    ['multi-page', '/lever/multi.html'],
  ])('reaches review on the %s fixture in dry-run, with a screenshot, submitting nothing', async (_name, pathname) => {
    const outcome = await apply(pathname);
    expect(outcome).toMatchObject({ kind: 'review', step: 'review' });
    expect((await shots()).length).toBeGreaterThan(1);
    expect((await stored()).ats).toBe('lever');
    expect(posts()).toEqual([]);
  });

  it('stops with a captcha, exit-20 style, when the hCaptcha is visible, and does not retry', async () => {
    const outcome = await apply('/lever/apply.html?captcha=1');
    expect(outcome).toMatchObject({ kind: 'blocked', blocked: { reason: 'captcha' } });
    expect(posts()).toEqual([]);
  });

  it('does not mistake the page\'s invisible hCaptcha for a challenge', async () => {
    expect(await apply('/lever/apply.html')).toMatchObject({ kind: 'review' });
  });
});
