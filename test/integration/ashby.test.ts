import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createActionGuard, GuardStop } from '../../src/browser/guard.ts';
import { launchBrowser } from '../../src/browser/launcher.ts';
import { commandRegistry } from '../../src/cli/commands/index.ts';
import { createResumeCommand } from '../../src/cli/commands/resume.ts';
import { createRunCommand } from '../../src/cli/commands/run.ts';
import { main } from '../../src/cli/main.ts';
import { detect } from '../../src/detect/index.ts';
import { loadDriver, loadDrivers } from '../../src/drivers/registry.ts';
import ashby from '../../src/drivers/ashby/index.ts';
import type { EngineDeps } from '../../src/engine/run.ts';
import { ProfileSchema } from '../../src/profile/schema.ts';
import { applicationId } from '../../src/state/index.ts';
import type { AtsTarget, FieldStatus, StepResult } from '../../src/types.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { useFixtureServer } from '../support/use-fixture-server.ts';

const server = useFixtureServer();
const { newPage } = useFixtureBrowser(server);

const profileData = (extra: Record<string, unknown> = {}) => syntheticProfile({
  dummy: true,
  person: { firstName: 'Zebulon', lastName: 'Quillfeather' },
  contact: { email: 'zeb@quill.example', phone: '+1 555-0142' },
  pronouns: 'They/them',
  location: 'Springfield, Exampleland',
  links: { linkedin: 'https://quill.example/in/zebulon' },
  resume: '__RESUME__',
  answers: {
    'why do you want to work here': 'It fits what I build.',
    'which languages do you work in': ['TypeScript', 'Go'],
  },
  ...extra,
});

let home: string;
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'ja-ashby-'));
  await writeFile(path.join(home, 'resume.pdf'), '%PDF-1.4 fake', { mode: 0o600 });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

const profileJson = (extra?: Record<string, unknown>) =>
  JSON.stringify(profileData(extra)).replace('__RESUME__', path.join(home, 'resume.pdf'));
const parsedProfile = (extra?: Record<string, unknown>) => ProfileSchema.parse(JSON.parse(profileJson(extra)));

/** The values the form's own state should hold once the profile has won. */
const expectedModel = {
  _systemfield_name: 'Zebulon Quillfeather',
  _systemfield_email: 'zeb@quill.example',
  phone: '+1 555-0142',
  _systemfield_resume: 'resume.pdf',
  _systemfield_location: 'Springfield, Exampleland',
  linkedin: 'https://quill.example/in/zebulon',
  authorized: 'Yes',
  sponsorship: 'No',
  pronouns: 'They/them',
  why: 'It fits what I build.',
  languages: ['TypeScript', 'Go'],
  hobby: '',
  eeo_gender: 'Decline to self-identify',
  eeo_race: 'Decline to self-identify',
  eeo_hispanic: 'Decline to self-identify',
  eeo_veteran: 'I decline to self-identify',
  eeo_disability: 'I do not want to answer',
};

const url = (query = '', page = 'application') => `${server().origin}/ashby/${page}.html${query}`;
const target = (query = '', page = 'application'): AtsTarget =>
  ({ ats: 'ashby', boardToken: 'fixtureco', jobId: 'job-1', applyUrl: url(query, page) });

describe('Ashby driver through the engine', () => {
  const secrets = ['Zebulon', 'Quillfeather', 'zeb@quill.example', '555-0142', 'It fits what I build'];

  function setup(page = 'application') {
    return {
      resolve: vi.fn<EngineDeps['resolve']>(async () => target('', page)),
      getJobHints: vi.fn<EngineDeps['getJobHints']>(async () => ({ open: 'unknown' as const, expectedQuestions: [] })),
      detect: vi.fn<EngineDeps['detect']>(detect),
      loadDriver: vi.fn<EngineDeps['loadDriver']>(loadDriver),
      acquireLock: vi.fn<EngineDeps['acquireLock']>(async () => async () => undefined),
      launch: vi.fn<EngineDeps['launch']>(launchBrowser),
    };
  }

  async function cli(deps: Partial<EngineDeps>, args: string[]) {
    const out = { write: vi.fn<(text: string) => void>() };
    const err = { write: vi.fn<(text: string) => void>() };
    const registry = { ...commandRegistry, apply: createRunCommand('review', deps), resume: createResumeCommand(deps) };
    const code = await main([...args, '--json', '--headless', '--profile', path.join(home, 'profile.json')], out, err,
      { registry, io: { input: new PassThrough(), isTTY: false } });
    const stdout = out.write.mock.calls.map(([text]) => text).join('');
    const stderr = err.write.mock.calls.map(([text]) => text).join('');
    return { code, stdout, stderr, result: JSON.parse(stdout) as Record<string, unknown> };
  }

  const state = async (id: string) =>
    JSON.parse(await readFile(path.join(home, 'applications', id, 'state.json'), 'utf8')) as {
      fields: FieldStatus[]; completedSteps: string[]; lastResult?: { status: string };
    };

  beforeEach(async () => {
    vi.stubEnv('JOB_APPLIER_HOME', home);
    await writeFile(path.join(home, 'profile.json'), profileJson(), { mode: 0o600 });
  });

  it('reaches review with every mapped field filled and never clicks Submit', async () => {
    const run = await cli(setup(), [url()]);
    expect(run.result).toMatchObject({ status: 'review', step: 'review' });
    expect(run.code).toBe(0);

    const { fields, completedSteps, lastResult } = await state(applicationId(target()));
    expect(lastResult?.status).toBe('review');
    expect(completedSteps).toEqual(['resume', 'application', 'voluntary']);
    const by = (status: FieldStatus['status']) => fields.filter((field) => field.status === status).map((field) => field.key);
    // The one question the profile cannot answer is optional, so it is skipped, not guessed.
    expect(by('skipped')).toEqual(['favorite hobby']);
    expect(by('mismatch')).toEqual([]);
    expect(by('filled').sort()).toEqual([
      'are you hispanic latino', 'are you legally authorized to work in the united states', 'current location',
      'disability status', 'email', 'gender', 'linkedin profile', 'name', 'phone', 'pronouns', 'race', 'resume',
      'veteran status', 'which languages do you work in', 'why do you want to work here',
      'will you now or in the future require sponsorship',
    ]);
    // Labels, never values, are what the run records.
    for (const secret of secrets) expect(run.stdout + run.stderr + JSON.stringify(fields)).not.toContain(secret);
    // Submit Application is on the page, and was neither clicked nor posted.
    expect(server().requests.filter((request) => request.method === 'POST' && request.path === '/ashby/submit')).toEqual([]);
  });

  it('is not stopped by the invisible reCAPTCHA Ashby loads, and the resume is verified', async () => {
    const run = await cli(setup(), [url()]);
    expect(run.result).toMatchObject({ status: 'review' });
    const { fields } = await state(applicationId(target()));
    expect(fields.find((field) => field.key === 'resume')).toMatchObject({ status: 'filled' });
  });

  it.each(['?captcha=visible', '?captcha=escalated'])(
    'still stops with exit 20 on a visible reCAPTCHA (%s)', async (query) => {
      const run = await cli({ ...setup(), resolve: vi.fn<EngineDeps['resolve']>(async () => target(query)) }, [url(query)]);
      expect(run.code).toBe(20);
      expect(run.result).toMatchObject({ status: 'blocked', blocked: { reason: 'captcha' } });
    },
  );

  it('stops with exit 10 on an unknown required question, then resume reaches review', async () => {
    const id = applicationId(target());
    const run = await cli(setup('application-unknown'), [url('', 'application-unknown')]);
    expect(run.code).toBe(10);
    expect(run.result).toMatchObject({
      appId: id, status: 'needs-input', step: 'application',
      pendingQuestions: [{ key: 'what is your notice period', label: 'What is your notice period?', type: 'text', required: true }],
    });
    for (const secret of secrets) expect(run.stdout + run.stderr).not.toContain(secret);
    // Nothing was typed into the form before asking.
    expect((await state(id)).fields).toEqual([]);

    const answers = path.join(home, 'answers.json');
    await writeFile(answers, JSON.stringify({ 'What is your notice period?': 'Two weeks' }), { mode: 0o600 });
    const resumed = await cli(setup('application-unknown'), ['resume', id, '--answers', answers]);
    expect(resumed.code).toBe(0);
    expect(resumed.result).toMatchObject({ appId: id, status: 'review' });
    const { fields } = await state(id);
    expect(fields.find((field) => field.key === 'what is your notice period')).toMatchObject({ status: 'filled' });
    expect(fields.filter((field) => field.status === 'mismatch')).toEqual([]);
  });
});

describe('Ashby driver against the resume parser', () => {
  async function drive(query: string) {
    const page = await newPage();
    await page.goto(url(query));
    const guard = createActionGuard({ mode: 'dry-run', logger: { warn: () => undefined }, dangerousActions: ashby.dangerousActions });
    const results: StepResult[] = [];
    for await (const result of ashby.steps({
      page, guard, target: target(query), mode: 'dry-run', appId: 'app', profile: parsedProfile(),
    })) results.push(result);
    return { page, guard, results };
  }

  const snapshot = (page: Awaited<ReturnType<typeof newPage>>) =>
    page.evaluate('({ model: window.__fixture.model, parseApplied: window.__fixture.parseApplied, submitted: window.__fixture.submitted })') as
      Promise<{ model: unknown; parseApplied: boolean; submitted: boolean }>;

  it.each([
    ['no extra overwrite', ''],
    ['a late overwrite set off by filling another field', '?parse=late'],
    ['a late overwrite on a timer, mid-fill', '?parse=timer'],
    ['a busy marker that appears only after the upload returns', '?parse=delayed'],
  ])(
    'leaves the profile values in place after the parse overwrites fields: %s',
    async (_name, query) => {
      const { page, results } = await drive(query);
      const { model, parseApplied, submitted } = await snapshot(page);
      // The parse really overwrote fields; the read-back below is therefore not trivially true.
      expect(parseApplied).toBe(true);
      expect(model).toEqual(expectedModel);
      expect(submitted).toBe(false);
      // And the DOM shows the same thing the state holds.
      expect(await page.locator('#_systemfield_name').inputValue()).toBe('Zebulon Quillfeather');
      expect(await page.locator('#_systemfield_email').inputValue()).toBe('zeb@quill.example');
      expect(await page.locator('#phone').inputValue()).toBe('+1 555-0142');
      expect(await page.locator('#linkedin').inputValue()).toBe('https://quill.example/in/zebulon');
      expect(await page.locator('.ashby-application-form-location-value').innerText()).toBe('Springfield, Exampleland');
      expect(results.map((result) => result.kind === 'blocked' ? 'blocked' : result.step)).toEqual(['resume', 'application', 'voluntary', 'review']);
      const fields = results.flatMap((result) => result.kind === 'filled' ? result.fields : []);
      expect(fields.filter((field) => field.status === 'mismatch')).toEqual([]);
    },
  );

  it('refuses a click on Submit Application', async () => {
    const { page, guard } = await drive('');
    await expect(guard(page.getByRole('button', { name: 'Submit Application' }), { kind: 'click' }))
      .rejects.toBeInstanceOf(GuardStop);
    expect((await snapshot(page)).submitted).toBe(false);
  });
});

describe('Ashby driver module', () => {
  it('is discovered by the registry and matches Ashby URLs only', async () => {
    const drivers = await loadDrivers();
    expect(drivers.get('ashby')).toBe(ashby);
    expect(ashby.matches(new URL('https://jobs.ashbyhq.com/lyzr/4eebecc9-5d3c-4033-b0c3-bd0624abb272/application'))).toBe(true);
    expect(ashby.matches(new URL('https://boards.greenhouse.io/acme/jobs/1'))).toBe(false);
    expect(ashby.verificationSenders).toEqual([]);
  });

  it('confirms the rendered application and nothing else', async () => {
    const page = await newPage();
    await page.goto(url());
    await page.locator('.ashby-application-form-container').waitFor();
    expect(await ashby.confirm(page)).toBe(true);
    await page.goto(`${server().origin}/generic/form.html`);
    expect(await ashby.confirm(page)).toBe(false);
  });
});
