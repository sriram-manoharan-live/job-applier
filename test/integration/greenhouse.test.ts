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
import { detect } from '../../src/detect/index.ts';
import driver from '../../src/drivers/greenhouse/index.ts';
import { loadDriver } from '../../src/drivers/registry.ts';
import type { EngineDeps } from '../../src/engine/run.ts';
import { greenhouseHints } from '../../src/metadata/greenhouse.ts';
import { applicationId } from '../../src/state/index.ts';
import type { AtsTarget, JobHints, RunContext } from '../../src/types.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';
import ordergroove from '../fixtures/metadata/greenhouse-ordergroove.json' with { type: 'json' };

const { openFixture } = useFixtureBrowser();
const secrets = ['Zebulon', 'Quillfeather', 'zeb@quill.example', '555-0199', 'Shelbyville'];
const base = () => `${inject('fixtureOrigin')}/greenhouse/hosted.html`;
const extra = () => `${inject('fixtureOrigin')}/greenhouse/extra.html`;
const target = (applyUrl: string): AtsTarget => ({ ats: 'greenhouse', boardToken: 'acme', jobId: '1', applyUrl });
const hints = (jobId = '8752556002') => greenhouseHints(ordergroove, { ...target(base()), jobId }) as JobHints;

let home: string;
const profilePath = () => path.join(home, 'profile.json');
const appId = (applyUrl = base()) => applicationId(target(applyUrl));
const state = async (applyUrl = base()) =>
  JSON.parse(await readFile(path.join(home, 'applications', appId(applyUrl), 'state.json'), 'utf8')) as Record<string, unknown>;

beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'ja-greenhouse-'));
  vi.stubEnv('JOB_APPLIER_HOME', home);
  await writeFile(path.join(home, 'resume.pdf'), '%PDF-1.4 fake', { mode: 0o600 });
  await writeFile(profilePath(), JSON.stringify(syntheticProfile({
    dummy: true,
    person: { firstName: 'Zebulon', lastName: 'Quillfeather' },
    contact: { email: 'zeb@quill.example', phone: '+1 212 555-0199' },
    links: { linkedin: 'https://linkedin.example/in/zeb' },
    location: 'Shelbyville, Exampleland',
    resume: path.join(home, 'resume.pdf'),
    answers: { 'why do you want to work here': 'Synthetic enthusiasm.' },
  })), { mode: 0o600 });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

function deps(applyUrl: string, expected: JobHints = { open: 'unknown', expectedQuestions: [] }) {
  return {
    resolve: vi.fn<EngineDeps['resolve']>(async () => target(applyUrl)),
    getJobHints: vi.fn<EngineDeps['getJobHints']>(async () => expected),
    detect,
    // The real driver, discovered the way a run discovers it.
    loadDriver: vi.fn<EngineDeps['loadDriver']>((ats) => loadDriver(ats)),
    acquireLock: vi.fn<EngineDeps['acquireLock']>(async () => async () => undefined),
    launch: vi.fn<EngineDeps['launch']>(launchBrowser),
  };
}

async function cli(engine: Partial<EngineDeps>, args: string[]) {
  const out = { write: vi.fn<(text: string) => void>() };
  const err = { write: vi.fn<(text: string) => void>() };
  const input = new PassThrough();
  input.end();
  const registry = { ...commandRegistry, apply: createRunCommand('review', engine), resume: createResumeCommand(engine) };
  const code = await main([...args, '--json', '--headless', '--profile', profilePath()], out, err,
    { registry, io: { input, isTTY: false } });
  const stdout = out.write.mock.calls.map(([text]) => text).join('');
  const stderr = err.write.mock.calls.map(([text]) => text).join('');
  return { code, stdout, stderr, result: JSON.parse(stdout) as Record<string, unknown> };
}

const fieldsOf = async (applyUrl = base()) => (await state(applyUrl))['fields'] as { key: string; step: string; status: string; reason?: string }[];

describe('Greenhouse hosted form through the engine', () => {
  it('fills every mapped field, sets the coordinates and reaches review without submitting', async () => {
    const run = await cli(deps(base(), hints()), [base()]);
    expect(run.code).toBe(0);
    expect(run.result).toMatchObject({ status: 'review', step: 'review' });
    const fields = await fieldsOf();
    const statusOf = (key: string) => fields.find((field) => field.key === key)?.status;
    for (const key of [
      'first name', 'last name', 'email', 'phone', 'location', 'resume cv', 'linkedin profile',
      'are you legally authorized to work in the united states', 'do you require visa sponsorship',
      'why do you want to work here',
    ]) expect(statusOf(key), key).toBe('filled');
    expect(fields.filter((field) => field.status === 'mismatch')).toEqual([]);
    // Nothing in the profile maps to these.
    expect(fields.filter((field) => field.status === 'skipped').map((field) => field.key)).toEqual([
      'preferred first name', 'cover letter', 'website', 'which of these tools have you used',
    ]);
    expect((await state())['completedSteps']).toEqual(['contact', 'location', 'questions']);
    for (const secret of secrets) expect(run.stdout + run.stderr).not.toContain(secret);
  });

  it('shows the page the filled values, the coordinates and an untouched Submit', async () => {
    const { page } = await openFixture('/greenhouse/hosted.html');
    const guard = createActionGuard({ mode: 'dry-run', logger: { warn: vi.fn() }, dangerousActions: driver.dangerousActions });
    const context = { page, guard, target: target(base()), mode: 'dry-run', appId: 'a', profile: JSON.parse(await readFile(profilePath(), 'utf8')) } as RunContext;
    const results = [];
    for await (const result of driver.steps(context)) results.push(result);
    expect(results.map((result) => result.kind)).toEqual(['filled', 'filled', 'filled', 'review']);
    const skipped = results.flatMap((result) => result.kind === 'filled' ? result.fields : [])
      .filter((field) => field.status === 'skipped').map((field) => [field.key, field.reason]);
    expect(skipped).toEqual([
      ['preferred first name', 'no answer'], ['cover letter', 'no answer'], ['website', 'no answer'],
      ['which of these tools have you used', 'unsupported control'],
    ]);
    const model = await page.evaluate<Record<string, string>>('window.__fixture.model');
    expect(model).toMatchObject({
      first_name: 'Zebulon', 'candidate-location': 'Shelbyville, Exampleland', resume: 'resume.pdf',
      authorized: 'Yes', sponsorship: '0',
    });
    // The voluntary self-identification block belongs to the EEO ticket.
    expect(model).not.toHaveProperty('gender');
    expect(await page.locator('#job_application_latitude').inputValue()).toBe('11.75');
    expect(await page.locator('#job_application_longitude').inputValue()).toBe('21.5');
    expect(await page.evaluate('window.__fixture.clicks')).toEqual([]);
  });

  it('refuses the submit and send-code controls in dry-run', async () => {
    const { page } = await openFixture('/greenhouse/hosted.html');
    const guard = createActionGuard({ mode: 'dry-run', logger: { warn: vi.fn() }, dangerousActions: driver.dangerousActions });
    await expect(guard(page.getByRole('button', { name: 'Submit application' }), { kind: 'click' }))
      .rejects.toMatchObject({ actionClass: 'submit' });
    await expect(guard(page.getByRole('button', { name: 'Send verification code' }), { kind: 'click' }))
      .rejects.toBeInstanceOf(GuardStop);
    await expect(guard(page.getByRole('link', { name: 'Resend code' }), { kind: 'click' }))
      .rejects.toMatchObject({ actionClass: 'send-verification' });
    // Caught by the form's submit selector even without the accessible name.
    await page.locator('#submit').evaluate((button) => { button.textContent = 'Go'; });
    await expect(guard(page.locator('#submit'), { kind: 'click' })).rejects.toMatchObject({ actionClass: 'submit' });
    expect(await page.evaluate('window.__fixture.clicks')).toEqual([]);
  });

  it('flags an expected required question the page does not show', async () => {
    const withExtra = { ...hints(), expectedQuestions: [...hints().expectedQuestions, { label: 'Pronouns', required: true, source: 'questions' as const }] };
    const run = await cli(deps(base(), withExtra), [base()]);
    expect(run.code).toBe(0);
    expect(await fieldsOf()).toContainEqual(
      expect.objectContaining({ key: 'pronouns', step: 'questions', label: 'Pronouns', status: 'skipped' }),
    );
  });

  it('stops for an unknown required question, then resumes to review once it is answered', async () => {
    const stopped = await cli(deps(extra()), [extra()]);
    expect(stopped.code).toBe(10);
    const question = {
      key: 'how did you hear about us', label: 'How did you hear about us?', type: 'select',
      options: ['LinkedIn', 'Referral', 'Job board'], required: true,
    };
    const arrangement = {
      key: 'preferred work arrangement', label: 'Preferred work arrangement', type: 'select',
      options: ['Remote', 'Hybrid'], required: true,
    };
    expect(stopped.result).toMatchObject({ status: 'needs-input', step: 'questions', pendingQuestions: [question, arrangement] });
    for (const secret of secrets) expect(stopped.stdout + stopped.stderr).not.toContain(secret);

    const answers = path.join(home, 'answers.json');
    await writeFile(answers, JSON.stringify({ 'How did you hear about us?': 'referral', 'Preferred work arrangement': 'hybrid' }), { mode: 0o600 });
    const id = (stopped.result as { appId: string }).appId;
    const resumed = await cli(deps(extra()), ['resume', id, '--answers', answers]);
    expect(resumed.code).toBe(0);
    expect(resumed.result).toMatchObject({ status: 'review' });
    expect(JSON.parse(await readFile(profilePath(), 'utf8')).answers['how did you hear about us']).toBe('Referral');
    const fields = await fieldsOf(extra());
    const statusOf = (key: string) => fields.find((field) => field.key === key)?.status;
    expect(statusOf('how did you hear about us')).toBe('filled');
    expect(statusOf('preferred work arrangement')).toBe('filled');
    // A required control the driver cannot fill stands out in the review.
    expect(fields).toContainEqual(expect.objectContaining({
      key: 'which languages do you write', status: 'mismatch',
    }));
  }, 180_000); // Two full engine runs: slow when the whole suite shares the machine.

  it('asks for a missing resume and location as questions of their own type', async () => {
    const stored = JSON.parse(await readFile(profilePath(), 'utf8')) as Record<string, unknown>;
    delete stored['resume'];
    delete stored['location'];
    await writeFile(profilePath(), JSON.stringify(stored), { mode: 0o600 });
    const run = await cli(deps(base()), [base()]);
    expect(run.code).toBe(10);
    expect(run.result['pendingQuestions']).toEqual([
      { key: 'resume cv', label: 'Resume/CV', type: 'file', required: true },
      { key: 'location', label: 'Location', type: 'text', required: true },
    ]);
  });
});

describe('Greenhouse driver', () => {
  it('matches Greenhouse job URLs only', () => {
    expect(driver.matches(new URL('https://job-boards.greenhouse.io/acme/jobs/123'))).toBe(true);
    expect(driver.matches(new URL('https://boards.greenhouse.io/acme/jobs/123'))).toBe(true);
    expect(driver.matches(new URL('https://jobs.ashbyhq.com/acme/abc'))).toBe(false);
    expect(driver.matches(new URL('https://careers.example.net/acme/jobs/123'))).toBe(false);
  });

  it('writes a yes/no answer as words into a text box', async () => {
    for (const [answer, shown] of [[true, 'Yes'], [false, 'No']] as const) {
      const { page } = await openFixture('/greenhouse/hosted.html');
      const guard = createActionGuard({ mode: 'dry-run', logger: { warn: vi.fn() }, dangerousActions: driver.dangerousActions });
      const profile = JSON.parse(await readFile(profilePath(), 'utf8')) as { answers: Record<string, unknown> };
      profile.answers['why do you want to work here'] = answer;
      for await (const result of driver.steps({ page, guard, profile } as unknown as RunContext)) void result;
      expect(await page.locator('#motivation').inputValue()).toBe(shown);
    }
  });
});

describe('Greenhouse driver inside an embedded frame', () => {
  it('fills through the frame it is given', async () => {
    const { page } = await openFixture('/greenhouse/hosted.html');
    const guard = createActionGuard({ mode: 'dry-run', logger: { warn: vi.fn() }, dangerousActions: driver.dangerousActions });
    const profile = JSON.parse(await readFile(profilePath(), 'utf8')) as unknown;
    const context = { page, frame: page.mainFrame(), guard, profile, hints: hints() } as unknown as RunContext;
    const kinds = [];
    for await (const result of driver.steps(context)) kinds.push(result.kind);
    expect(kinds).toEqual(['filled', 'filled', 'filled', 'review']);
  });

  it('refuses to reach review on a page whose form it does not recognize', async () => {
    const { page } = await openFixture('/generic/form.html');
    const guard = createActionGuard({ mode: 'dry-run', logger: { warn: vi.fn() }, dangerousActions: driver.dangerousActions });
    const profile = JSON.parse(await readFile(profilePath(), 'utf8')) as unknown;
    const kinds: string[] = [];
    const run = async () => { for await (const result of driver.steps({ page, guard, profile } as unknown as RunContext)) kinds.push(result.kind); };
    await expect(run()).rejects.toThrow(/not recognized/);
    expect(kinds).toEqual([]);
  });

  it('confirms only a page with the Greenhouse form', async () => {
    const { page } = await openFixture('/greenhouse/hosted.html');
    expect(await driver.confirm(page)).toBe(true);
    const plain: Page = (await openFixture('/generic/form.html')).page;
    expect(await driver.confirm(plain)).toBe(false);
  });
});
