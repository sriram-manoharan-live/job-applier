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
import type { AtsTarget, JobHints, RunContext, StepResult } from '../../src/types.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';
import ordergroove from '../fixtures/metadata/greenhouse-ordergroove.json' with { type: 'json' };

const { openFixture } = useFixtureBrowser();
const secrets = ['Zebulon', 'Quillfeather', 'zeb@quill.example', '555-0199', 'Shelbyville'];
const base = () => `${inject('fixtureOrigin')}/greenhouse/hosted.html`;
const extra = () => `${inject('fixtureOrigin')}/greenhouse/extra.html`;
const target = (applyUrl: string): AtsTarget => ({ ats: 'greenhouse', boardToken: 'acme', jobId: '1', applyUrl });
const hints = (jobId = '8752556002') => greenhouseHints(ordergroove, { ...target(base()), jobId }) as JobHints;

const dryRunGuard = () =>
  createActionGuard({ mode: 'dry-run', logger: { warn: vi.fn() }, dangerousActions: driver.dangerousActions });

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
    // Relative to the profile, as people write it.
    resume: 'resume.pdf',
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

const storedProfile = async () => JSON.parse(await readFile(profilePath(), 'utf8')) as { answers: Record<string, unknown>; [key: string]: unknown };
/** The profile as the loader hands it to a driver: the resume resolved next to the profile. */
const loadedProfile = async () => ({ ...await storedProfile(), resumePath: path.join(home, 'resume.pdf') });
/** A direct driver run: every result, or the error it ended with. */
async function runSteps(context: Partial<RunContext>) {
  const results: StepResult[] = [];
  for await (const result of driver.steps(context as RunContext)) results.push(result);
  return results;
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
    const guard = dryRunGuard();
    const context = { page, guard, target: target(base()), mode: 'dry-run', appId: 'a', profile: await loadedProfile() } as RunContext;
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
      first_name: 'Zebulon', email: 'zeb@quill.example', phone: '+1 212 555-0199',
      'candidate-location': 'Shelbyville, Exampleland', resume: 'resume.pdf',
      authorized: 'Yes', sponsorship: '0',
    });
    // The voluntary self-identification block belongs to the EEO ticket.
    expect(model).not.toHaveProperty('gender');
    // The number went into the phone input, not the country-code picker beside it.
    expect(model).not.toHaveProperty('phone-country');
    expect(await page.locator('#job_application_latitude').inputValue()).toBe('11.75');
    expect(await page.locator('#job_application_longitude').inputValue()).toBe('21.5');
    expect(await page.evaluate('window.__fixture.clicks')).toEqual([]);
  });

  it('refuses the submit and send-code controls in dry-run', async () => {
    const { page } = await openFixture('/greenhouse/hosted.html');
    const guard = dryRunGuard();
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
    expect((await storedProfile()).answers['how did you hear about us']).toBe('Referral');
    const fields = await fieldsOf(extra());
    const statusOf = (key: string) => fields.find((field) => field.key === key)?.status;
    expect(statusOf('how did you hear about us')).toBe('filled');
    expect(statusOf('preferred work arrangement')).toBe('filled');
    // A required control the driver cannot fill stands out in the review.
    expect(fields).toContainEqual(expect.objectContaining({
      key: 'which languages do you write', status: 'mismatch',
    }));
  }, 180_000); // Two full engine runs: slow when the whole suite shares the machine.

  it('uses the default resume and asks for a missing location', async () => {
    const stored = await storedProfile();
    delete stored['resume'];
    delete stored['location'];
    await writeFile(profilePath(), JSON.stringify(stored), { mode: 0o600 });
    // Without `resume` the loader uses resume.pdf next to the profile, so only the location is asked.
    const run = await cli(deps(base()), [base()]);
    expect(run.code).toBe(10);
    expect(run.result['pendingQuestions']).toEqual([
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
      const guard = dryRunGuard();
      // A profile not from the loader: its resume path is used as given.
      const profile = { ...await storedProfile(), resume: path.join(home, 'resume.pdf') };
      profile.answers['why do you want to work here'] = answer;
      for await (const result of driver.steps({ page, guard, profile } as unknown as RunContext)) void result;
      expect(await page.locator('#motivation').inputValue()).toBe(shown);
    }
  });
});

describe('Greenhouse driver on uncommon pages', () => {
  it('reports a resume upload the server rejects', async () => {
    const { page } = await openFixture('/greenhouse/hosted.html');
    await page.route('**/upload', (route) => route.fulfill({ status: 500 }));
    const results = await runSteps({ page, guard: dryRunGuard(), profile: await loadedProfile() });
    const contact = results.find((result) => result.kind === 'filled' && result.step === 'contact');
    expect(contact?.kind === 'filled' && contact.fields.find((field) => field.key === 'resume cv'))
      .toMatchObject({ status: 'mismatch', reason: 'upload not confirmed' });
  });

  it('asks for the resume when the profile names none or the file is gone', async () => {
    const none = await storedProfile();
    delete none['resume'];
    const gone = { ...await storedProfile(), resumePath: path.join(home, 'missing.pdf') };
    for (const profile of [none, gone]) {
      const { page } = await openFixture('/greenhouse/hosted.html');
      const results = await runSteps({ page, guard: dryRunGuard(), profile });
      expect(results.at(-1)).toEqual({
        kind: 'needs-input', step: 'questions',
        questions: [{ key: 'resume cv', label: 'Resume/CV', type: 'file', required: true }],
      });
    }
  });

  it('names a field without a label by its first line of text', async () => {
    const { page } = await openFixture('/greenhouse/hosted.html');
    await page.locator('#custom_fields').evaluate((fields) => fields.insertAdjacentHTML('beforeend',
      '<div class="field"><div>Portfolio notes</div><textarea id="notes"></textarea></div>'));
    const results = await runSteps({ page, guard: dryRunGuard(), profile: await loadedProfile() });
    const questions = results.find((result) => result.kind === 'filled' && result.step === 'questions');
    expect(questions?.kind === 'filled' && questions.fields).toContainEqual(
      expect.objectContaining({ key: 'portfolio notes', status: 'skipped', reason: 'no answer' }));
  });

  it('asks without choices when a picker cannot be opened, but stops on a refused action', async () => {
    const opening = (error: Error) => {
      const guard = dryRunGuard();
      return vi.fn<RunContext['guard']>(async (locator, action) => {
        if (action.kind === 'click' && await locator.getAttribute('id') === 'referral') throw error;
        return guard(locator, action);
      });
    };
    const { page } = await openFixture('/greenhouse/extra.html');
    const results = await runSteps({ page, guard: opening(new Error('covered')), profile: await loadedProfile() });
    expect(results.at(-1)).toMatchObject({
      kind: 'needs-input',
      questions: [{ key: 'how did you hear about us', type: 'select', required: true }, { key: 'preferred work arrangement' }],
    });
    const last = results.at(-1);
    expect(last?.kind === 'needs-input' && last.questions[0]).not.toHaveProperty('options');

    // A picker that opens with nothing in it.
    const empty = (await openFixture('/greenhouse/extra.html')).page;
    const guard = dryRunGuard();
    const emptied = vi.fn<RunContext['guard']>(async (locator, action) => {
      // Read before acting: a clicked option may leave the page.
      const referral = action.kind === 'click' && await locator.getAttribute('id') === 'referral';
      await guard(locator, action);
      if (referral) {
        await locator.evaluate((input) => input.nextElementSibling?.replaceChildren());
      }
    });
    const asked = (await runSteps({ page: empty, guard: emptied, profile: await loadedProfile() })).at(-1);
    expect(asked?.kind === 'needs-input' && asked.questions[0]).not.toHaveProperty('options');

    const again = (await openFixture('/greenhouse/extra.html')).page;
    await expect(runSteps({ page: again, guard: opening(new GuardStop('submit', 'refused')), profile: await loadedProfile() }))
      .rejects.toBeInstanceOf(GuardStop);
  });
});

describe('Greenhouse driver attachments', () => {
  it('uploads a file the person saved as the answer, and not the resume, for another attachment', async () => {
    const { page } = await openFixture('/greenhouse/hosted.html');
    const letter = path.join(home, 'letter.pdf');
    await writeFile(letter, '%PDF-1.4 letter', { mode: 0o600 });
    const profile = await loadedProfile();
    profile.answers['cover letter'] = letter;
    await runSteps({ page, guard: dryRunGuard(), profile });
    expect(await page.evaluate('window.__fixture.model.cover_letter')).toBe('letter.pdf');
    expect(await page.evaluate('window.__fixture.model.resume')).toBe('resume.pdf');
  });

  it('ignores a saved file answer that is not a readable file', async () => {
    const { page } = await openFixture('/greenhouse/hosted.html');
    const profile = await loadedProfile();
    profile.answers['cover letter'] = path.join(home, 'nothing.pdf');
    await runSteps({ page, guard: dryRunGuard(), profile });
    expect(await page.evaluate('window.__fixture.model.cover_letter')).toBeUndefined();
  });

  it('uploads nothing for a directory, or for a profile value that a file field happens to match', async () => {
    const { page } = await openFixture('/greenhouse/hosted.html');
    await page.locator('#custom_fields').evaluate((fields) => fields.insertAdjacentHTML('beforeend',
      '<div class="field"><span>Email address</span><input type="file" id="mailbox"></div>'));
    const profile = await loadedProfile();
    profile.answers['cover letter'] = home;
    // Even a readable path in the profile is not an answer for an upload that merely matches it.
    (profile as Record<string, unknown>)['contact'] = { email: path.join(home, 'resume.pdf'), phone: '1' };
    await runSteps({ page, guard: dryRunGuard(), profile });
    expect(await page.evaluate('window.__fixture.model.cover_letter')).toBeUndefined();
    expect(await page.evaluate('window.__fixture.model.mailbox')).toBeUndefined();
  });

  it('keeps the resume for the resume upload alone', async () => {
    const { page } = await openFixture('/greenhouse/hosted.html');
    await page.locator('#custom_fields').evaluate((fields) => fields.insertAdjacentHTML('beforeend',
      '<div class="field"><span>Upload your CV for the recruiter *</span><input type="file" id="other"></div>'));
    const results = await runSteps({ page, guard: dryRunGuard(), profile: await loadedProfile() });
    expect(results.at(-1)).toMatchObject({
      kind: 'needs-input',
      questions: [{ key: 'upload your cv for the recruiter', type: 'file', required: true }],
    });
    expect(await page.evaluate('window.__fixture.model.other')).toBeUndefined();
  });
});

describe('Greenhouse driver inside an embedded frame', () => {
  it('fills through the frame it is given', async () => {
    const { page } = await openFixture('/greenhouse/hosted.html');
    const guard = dryRunGuard();
    const profile = await loadedProfile();
    const context = { page, frame: page.mainFrame(), guard, profile, hints: hints() } as unknown as RunContext;
    const kinds = [];
    for await (const result of driver.steps(context)) kinds.push(result.kind);
    expect(kinds).toEqual(['filled', 'filled', 'filled', 'review']);
  });

  it('refuses to reach review on a page whose form it does not recognize', async () => {
    const { page } = await openFixture('/generic/form.html');
    const guard = dryRunGuard();
    const profile = await storedProfile();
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
