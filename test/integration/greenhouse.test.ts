import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import type { BrowserContext, Page } from 'playwright';
import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { createActionGuard, GuardStop } from '../../src/browser/guard.ts';
import { launchBrowser } from '../../src/browser/launcher.ts';
import { commandRegistry } from '../../src/cli/commands/index.ts';
import { createResumeCommand } from '../../src/cli/commands/resume.ts';
import { createRunCommand } from '../../src/cli/commands/run.ts';
import { main } from '../../src/cli/main.ts';
import { detect } from '../../src/detect/index.ts';
import { fillBlock, scan, sections } from '../../src/drivers/greenhouse/form.ts';
import driver from '../../src/drivers/greenhouse/index.ts';
import { loadDriver } from '../../src/drivers/registry.ts';
import type { EngineDeps } from '../../src/engine/run.ts';
import { checkAnswer } from '../../src/engine/answers.ts';
import { greenhouseHints } from '../../src/metadata/greenhouse.ts';
import { resolve } from '../../src/resolve/index.ts';
import type { HttpClient } from '../../src/net/index.ts';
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
    // The all-decline profile answers every self-identification question the page shows (Race stays hidden).
    for (const key of [
      'gender', 'are you hispanic latino', 'veteran status', 'disability status', 'how would you describe your gender identity',
    ]) expect(statusOf(key), key).toBe('filled');
    expect(fields.map((field) => field.key)).not.toContain('race');
    expect((await state())['completedSteps']).toEqual(['contact', 'location', 'questions', 'eeo']);
    for (const secret of secrets) expect(run.stdout + run.stderr).not.toContain(secret);
  });

  it('shows the page the filled values, the coordinates and an untouched Submit', async () => {
    const { page } = await openFixture('/greenhouse/hosted.html');
    const guard = dryRunGuard();
    const context = { page, guard, target: target(base()), mode: 'dry-run', appId: 'a', profile: await loadedProfile() } as RunContext;
    const results = [];
    for await (const result of driver.steps(context)) results.push(result);
    expect(results.map((result) => result.kind)).toEqual(['filled', 'filled', 'filled', 'filled', 'review']);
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
    expect(model).toMatchObject({
      gender: 'Decline To Self Identify', hispanic_ethnicity: 'Decline To Self Identify', veteran_status: '3',
      disability_status: 'I do not want to answer', gender_identity: 'I prefer not to answer',
    });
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
    expect(kinds).toEqual(['filled', 'filled', 'filled', 'filled', 'review']);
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

const voluntaryProfile = async (voluntary: Record<string, string>) => {
  const profile = await loadedProfile() as unknown as Record<string, unknown>;
  return { ...profile, voluntary: { ...(profile['voluntary'] as object), ...voluntary } } as unknown as Awaited<ReturnType<typeof loadedProfile>>;
};
const model = (page: Page) => page.evaluate<Record<string, string>>('window.__fixture.model');

describe('Greenhouse self-identification questions', () => {
  it('answers from profile.voluntary, and reveals and answers Race after Hispanic/Latino "No"', async () => {
    const { page } = await openFixture('/greenhouse/hosted.html');
    const profile = await voluntaryProfile({
      gender: 'Female', hispanicLatino: 'No', race: 'Asian',
      veteran: 'I am not a protected veteran', disability: 'No, I do not have a disability',
    });
    const withHints = { ...hints(), expectedQuestions: [{ label: 'Veteran Status', required: true, source: 'compliance' as const }] };
    const results = await runSteps({ page, guard: dryRunGuard(), profile, hints: withHints });
    expect(results.map((result) => result.kind)).toEqual(['filled', 'filled', 'filled', 'filled', 'review']);
    expect(await model(page)).toMatchObject({
      gender: 'Female', hispanic_ethnicity: 'No', race: 'Asian', veteran_status: '2',
      disability_status: 'No, I do not have a disability', gender_identity: 'Woman',
    });
    const eeo = results.find((result) => result.kind === 'filled' && result.step === 'eeo');
    expect(eeo?.kind === 'filled' && eeo.fields.map((field) => [field.key, field.status])).toEqual([
      ['gender', 'filled'], ['are you hispanic latino', 'filled'], ['race', 'filled'], ['veteran status', 'filled'],
      ['disability status', 'filled'], ['how would you describe your gender identity', 'filled'],
    ]);
    // The expected question is on the page, so nothing is flagged as missing.
    const questions = results.find((result) => result.kind === 'filled' && result.step === 'questions');
    expect(questions?.kind === 'filled' && questions.fields.map((field) => field.key)).not.toContain('veteran status');
    expect(await page.evaluate('window.__fixture.clicks')).toEqual([]);
  });

  it.each([
    ['Decline', {
      gender: 'Decline To Self Identify', hispanic_ethnicity: 'Decline To Self Identify', veteran_status: '3',
      disability_status: 'I do not want to answer', gender_identity: 'I prefer not to answer',
    }],
    ['I prefer not to say', {
      gender: 'Decline To Self Identify', hispanic_ethnicity: 'Decline To Self Identify', veteran_status: '3',
      disability_status: 'I do not want to answer', gender_identity: 'I prefer not to answer',
    }],
  ])('picks the page\'s own wording of a decline answer for "%s"', async (word, expected) => {
    const { page } = await openFixture('/greenhouse/hosted.html');
    const profile = await voluntaryProfile({ gender: word, hispanicLatino: word, race: word, veteran: word, disability: word });
    await runSteps({ page, guard: dryRunGuard(), profile });
    const shown = await model(page);
    expect(shown).toMatchObject(expected);
    // Declining ethnicity leaves Race hidden.
    expect(shown).not.toHaveProperty('race');
    expect(await page.evaluate('window.__fixture.clicks')).toEqual([]);
  });

  it('skips an answer that no checkbox offers', async () => {
    const { page } = await openFixture('/greenhouse/hosted.html');
    const results = await runSteps({ page, guard: dryRunGuard(), profile: await voluntaryProfile({ gender: 'Nonbinary' }) });
    const eeo = results.find((result) => result.kind === 'filled' && result.step === 'eeo');
    expect(eeo?.kind === 'filled' && eeo.fields.find((field) => field.key === 'how would you describe your gender identity'))
      .toMatchObject({ status: 'skipped' });
    expect(await model(page)).not.toHaveProperty('gender_identity');
  });

  it('asks for a required question that no profile value answers, together with the others, and fills the answers given', async () => {
    const { page } = await openFixture('/greenhouse/hosted.html');
    await page.locator('#demographic_questions').evaluate((block) => block.insertAdjacentHTML('beforeend',
      '<div class="field"><span>Preferred contact method *</span>' +
      '<label><input type="radio" name="contact" value="1"> Email</label>' +
      '<label><input type="radio" name="contact" value="2"> Phone</label></div>' +
      // A title written as a label is not one of the choices.
      '<div class="field"><label>Which communities do you belong to? *</label>' +
      '<label><input type="checkbox" name="communities" value="1"> Alpha</label>' +
      '<label><input type="checkbox" name="communities" value="2"> Beta</label></div>' +
      // A plain yes/no is not the EEO veteran question: the profile's sentence does not answer it.
      '<div class="field"><span>Are you a veteran? *</span>' +
      '<label><input type="radio" name="veteran_yes_no" value="1"> Yes</label>' +
      '<label><input type="radio" name="veteran_yes_no" value="2"> No</label></div>'));
    const profile = await voluntaryProfile({ veteran: 'I am not a protected veteran' });
    const results = await runSteps({ page, guard: dryRunGuard(), profile });
    const questions = [
      { key: 'preferred contact method', label: 'Preferred contact method', type: 'radio', required: true, options: ['Email', 'Phone'] },
      // One box is ticked, so one choice is asked for, not a list.
      { key: 'which communities do you belong to', label: 'Which communities do you belong to?', type: 'radio', required: true, options: ['Alpha', 'Beta'] },
      { key: 'are you a veteran', label: 'Are you a veteran?', type: 'radio', required: true, options: ['Yes', 'No'] },
    ] as const;
    expect(results.at(-1)).toEqual({ kind: 'needs-input', step: 'questions', questions });
    // The answers the person gives are saved as one choice each, and fill the form on resume.
    const answers: Record<string, unknown> = {};
    for (const [question, answer] of [[questions[0], 'Phone'], [questions[1], 'Beta'], [questions[2], 'No']] as const) {
      answers[question.key] = await checkAnswer({ ...question, options: [...question.options] }, answer);
    }
    expect(answers).toEqual({ 'preferred contact method': 'Phone', 'which communities do you belong to': 'Beta', 'are you a veteran': 'No' });
    const resumed = await runSteps({ page, guard: dryRunGuard(), profile: { ...profile, answers: { ...profile.answers, ...answers } } as typeof profile });
    expect(resumed.at(-1)).toEqual({ kind: 'review', step: 'review' });
    const checked = (name: string) => page.locator(`input[name=${name}]:checked`).evaluateAll((boxes) =>
      boxes.map((box) => (box as unknown as { value: string }).value));
    expect([await checked('contact'), await checked('communities'), await checked('veteran_yes_no')]).toEqual([['2'], ['2'], ['2']]);
  });

  it('clears a box ticked before, so a checkbox question carries one answer', async () => {
    const { page } = await openFixture('/greenhouse/hosted.html');
    await page.locator('input[name=gender_identity][value="2"]').check();
    await runSteps({ page, guard: dryRunGuard(), profile: await voluntaryProfile({ gender: 'Female' }) });
    expect(await page.locator('input[name=gender_identity]:checked').evaluateAll((boxes) =>
      boxes.map((box) => (box as unknown as { value: string }).value))).toEqual(['1']);
  });

  it('asks for a required choice question whose profile answer no option offers, and keeps the earlier box when the choice fails', async () => {
    const { page } = await openFixture('/greenhouse/hosted.html');
    await page.locator('#demographic_questions').evaluate((block) => block.insertAdjacentHTML('beforeend',
      '<div class="field"><span>Veteran Status *</span>' +
      '<label><input type="radio" name="vet_radio" value="1"> Veteran</label>' +
      '<label><input type="radio" name="vet_radio" value="2"> Not a veteran</label></div>'));
    const results = await runSteps({ page, guard: dryRunGuard(), profile: await voluntaryProfile({ veteran: 'Maybe' }) });
    expect(results.at(-1)).toEqual({
      kind: 'needs-input', step: 'questions',
      questions: [{ key: 'veteran status', label: 'Veteran Status', type: 'radio', required: true, options: ['Veteran', 'Not a veteran'] }],
    });
    // A choice that cannot be made leaves the box the person ticked before.
    await page.locator('input[name=gender_identity]').evaluateAll((boxes) => boxes.forEach((box) => {
      const input = box as unknown as { checked: boolean; disabled: boolean; value: string };
      input.checked = input.value === '2';
      input.disabled = input.value === '3';
    }));
    await runSteps({ page, guard: dryRunGuard(), profile: await voluntaryProfile({ veteran: 'Maybe', gender: 'Decline' }) });
    expect(await page.locator('input[name=gender_identity]:checked').evaluateAll((boxes) =>
      boxes.map((box) => (box as unknown as { value: string }).value))).toEqual(['2']);
  });

  it('does not flag an expected question the form keeps hidden as missing', async () => {
    const { page } = await openFixture('/greenhouse/hosted.html');
    const withHints = { ...hints(), expectedQuestions: [{ label: 'Race', required: true, source: 'compliance' as const }] };
    const results = await runSteps({ page, guard: dryRunGuard(), profile: await voluntaryProfile({ hispanicLatino: 'Decline' }), hints: withHints });
    const questions = results.find((result) => result.kind === 'filled' && result.step === 'questions');
    expect(questions?.kind === 'filled' && questions.fields.map((field) => field.key)).not.toContain('race');
    expect(await page.locator('#race-field').isVisible()).toBe(false);
  });

  it('reads each choice by its own name, takes a legend as the question, and skips hidden questions and answers repeated ones', async () => {
    const { page } = await openFixture('/greenhouse/hosted.html');
    await page.locator('#demographic_questions').evaluate((block) => block.insertAdjacentHTML('beforeend',
      // A title in a plain paragraph: the first choice's label is not taken as the question.
      '<div class="field"><p>Protected veteran status</p>' +
      '<input type="checkbox" id="vc1" name="veteran_check" value="1"><label for="vc1">Yes</label>' +
      '<input type="checkbox" id="vc2" name="veteran_check" value="2"><label for="vc2">No</label></div>' +
      '<fieldset class="field"><legend>Voluntary self-identification of disability</legend>' +
      '<label><input type="radio" name="disability_check" value="1"> Yes</label>' +
      '<label><input type="radio" name="disability_check" value="2"> No</label></fieldset>' +
      '<div class="field" style="display:none"><span>Hidden follow-up *</span><input type="text" id="hidden_follow_up"></div>' +
      '<div class="field"><label for="gender_again">Gender</label>' +
      '<select id="gender_again"><option value="">Select...</option><option>Female</option></select></div>'));
    const profile = await voluntaryProfile({ gender: 'Female', veteran: 'No', disability: 'No' });
    const results = await runSteps({ page, guard: dryRunGuard(), profile });
    // The hidden required question is neither asked nor filled.
    expect(results.at(-1)).toEqual({ kind: 'review', step: 'review' });
    // Injected inputs are not in the fixture's model: their checked boxes are read directly.
    const checked = (name: string) => page.locator(`input[name=${name}]:checked`).evaluateAll((boxes) =>
      boxes.map((box) => (box as unknown as { value: string }).value));
    expect(await checked('veteran_check')).toEqual(['2']);
    expect(await checked('disability_check')).toEqual(['2']);
    const eeo = results.find((result) => result.kind === 'filled' && result.step === 'eeo');
    const fields = eeo?.kind === 'filled' ? eeo.fields : [];
    expect(fields.map((field) => field.key)).not.toContain('hidden follow up');
    expect(fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'protected veteran status', status: 'filled' }),
      expect.objectContaining({ key: 'voluntary self identification of disability', status: 'filled' }),
    ]));
    // A repeated question is answered every time it is asked.
    expect(fields.filter((field) => field.key === 'gender').map((field) => field.status)).toEqual(['filled', 'filled']);
    expect(await page.locator('#gender_again').inputValue()).toBe('Female');
    expect(await page.evaluate('window.__fixture.clicks')).toEqual([]);
  });
});

describe('Greenhouse embedded on a company page', () => {
  const company = () => `${inject('fixtureOrigin')}/greenhouse/company.html?gh_jid=1`;
  const fixture = async (name: string) => await readFile(new URL(`../fixtures/greenhouse/${name}`, import.meta.url), 'utf8');

  /** The company's own page is public: what it serves, and where its Greenhouse links lead, is replaced offline. */
  function offline(
    routes: (context: BrowserContext) => Promise<void>,
    beforeClose?: (context: BrowserContext) => Promise<void>,
  ): Pick<EngineDeps, 'launch'> {
    return {
      launch: vi.fn<EngineDeps['launch']>(async (options) => {
        const browser = await launchBrowser(options);
        await routes(browser.context);
        // Lets a test read the page before the run closes it.
        return beforeClose ? { ...browser, close: async () => { await beforeClose(browser.context); await browser.close(); } } : browser;
      }),
    };
  }

  it('resolves to the hosted application from the page\'s embed script, and fills it to review', async () => {
    const origin = inject('fixtureOrigin');
    const html = await fixture('company.html');
    const client = { get: vi.fn(async (url: URL) => ({ response: new Response(html), finalUrl: String(url), hops: [String(url)] })) };
    const careers = 'https://careers.acme.example/jobs?gh_jid=1';
    const resolved = await resolve(careers, client as unknown as HttpClient);
    expect(resolved).toEqual({ ats: 'greenhouse', boardToken: 'acme', jobId: '1', applyUrl: 'https://job-boards.greenhouse.io/acme/jobs/1' });

    const engine = {
      ...deps(base()),
      resolve: vi.fn<EngineDeps['resolve']>(async (input) => await resolve(input, client as unknown as HttpClient)),
      ...offline(async (context) => {
        // The hosted page is served from the fixtures: its script and its upload go to the same host.
        await context.route('https://job-boards.greenhouse.io/**', async (route) => {
          const { pathname } = new URL(route.request().url());
          const mapped = pathname === '/acme/jobs/1' ? '/greenhouse/hosted.html'
            : pathname.endsWith('/shims/greenhouse.js') ? '/greenhouse/shims/greenhouse.js' : pathname;
          await route.fulfill({ response: await route.fetch({ url: origin + mapped }) });
        });
      }),
    };
    const run = await cli(engine, [careers]);
    expect(run.code).toBe(0);
    expect(run.result).toMatchObject({ status: 'review', step: 'review' });
    const fields = await fieldsOf(resolved && 'applyUrl' in resolved ? resolved.applyUrl : '');
    expect(fields.find((field) => field.key === 'gender')?.status).toBe('filled');
    expect(fields.filter((field) => field.status === 'mismatch')).toEqual([]);
  });

  it('fills the application inside the cross-origin iframe the embed script inserts', async () => {
    const detected = vi.fn<typeof detect>(detect);
    const shown: { clicks?: unknown; latitude?: string } = {};
    const engine = {
      ...deps(company()),
      detect: detected,
      ...offline(async (context) => {
        const script = await fixture('embed/job_board.js');
        await context.route('https://boards.greenhouse.io/embed/job_board/js*', (route) =>
          route.fulfill({ body: script, contentType: 'text/javascript' }));
      }, async (context) => {
        const frame = context.pages()[0]!.frames().find((candidate) => candidate.url().includes('/greenhouse/hosted.html'))!;
        shown.clicks = await frame.evaluate('window.__fixture.clicks');
        shown.latitude = await frame.locator('#job_application_latitude').inputValue();
      }),
    };
    const run = await cli(engine, [company()]);
    expect(run.code).toBe(0);
    expect(run.result).toMatchObject({ status: 'review', step: 'review' });
    expect(await detected.mock.results[0]!.value).toMatchObject({ kind: 'detected', ats: 'greenhouse', via: 'frame' });
    const fields = await fieldsOf(company());
    for (const key of ['first name', 'location', 'resume cv', 'gender', 'veteran status', 'disability status']) {
      expect(fields.find((field) => field.key === key)?.status, key).toBe('filled');
    }
    expect(fields.filter((field) => field.status === 'mismatch')).toEqual([]);
    expect((await state(company()))['completedSteps']).toEqual(['contact', 'location', 'questions', 'eeo']);
    // Inside the cross-origin frame: the location's coordinates are set and nothing was clicked.
    expect(shown.latitude).toMatch(/^-?\d/);
    expect(shown.clicks).toEqual([]);
    for (const secret of secrets) expect(run.stdout + run.stderr).not.toContain(secret);
  });
});

describe('Greenhouse job-boards layout (live QA link 3)', () => {
  const boardsExtra = () => `${inject('fixtureOrigin')}/greenhouse/job-boards-extra.html`;
  const careers = () => `${inject('fixtureOrigin')}/greenhouse/careers-embed.html`;

  /** The profile, with the country the form's required picker asks for. */
  async function withCountry() {
    const stored = await storedProfile();
    stored['address'] = { line1: 'Synthetic line', city: 'Shelbyville', state: 'EX', postalCode: '00000', country: 'Exampleland' };
    await writeFile(profilePath(), JSON.stringify(stored), { mode: 0o600 });
  }

  it('fills the page inside the frame of a company page with a cookie banner, and reaches review without submitting', async () => {
    await withCountry();
    const detected = vi.fn<typeof detect>(detect);
    const shown: { clicks?: unknown; model?: Record<string, string> } = {};
    const engine = {
      ...deps(careers()),
      detect: detected,
      launch: vi.fn<EngineDeps['launch']>(async (options) => {
        const browser = await launchBrowser(options);
        return {
          ...browser,
          close: async () => {
            const frame = browser.context.pages()[0]!.frames().find((candidate) => candidate.url().includes('/job-boards.html'))!;
            shown.clicks = await frame.evaluate('window.__fixture.clicks');
            shown.model = await frame.evaluate('window.__fixture.model');
            await browser.close();
          },
        };
      }),
    };
    const run = await cli(engine, [careers()]);
    expect(run.code).toBe(0);
    expect(run.result).toMatchObject({ status: 'review', step: 'review' });
    expect(await detected.mock.results[0]!.value).toMatchObject({ kind: 'detected', ats: 'greenhouse', via: 'frame' });
    const fields = await fieldsOf(careers());
    const statusOf = (key: string) => fields.find((field) => field.key === key)?.status;
    for (const key of [
      'first name', 'last name', 'email', 'country', 'phone', 'location city', 'resume cv', 'linkedin profile',
      'are you legally authorized to work in the united states', 'why do you want to work here',
      'gender', 'are you hispanic latino', 'veteran status',
    ]) expect(statusOf(key), key).toBe('filled');
    expect(fields.filter((field) => field.status === 'mismatch')).toEqual([]);
    expect(fields.filter((field) => field.status === 'skipped').map((field) => field.key)).toEqual([
      'preferred first name', 'cover letter', 'website',
    ]);
    expect((await state(careers()))['completedSteps']).toEqual(['contact', 'location', 'questions', 'eeo']);
    // The values reached the page, the hidden react-select copy was left alone, and nothing was clicked.
    expect(shown.model).toMatchObject({
      first_name: 'Zebulon', country: 'Exampleland', 'candidate-location': 'Shelbyville, Exampleland', resume: 'resume.pdf',
    });
    expect(shown.clicks).toEqual([]);
    for (const secret of secrets) expect(run.stdout + run.stderr).not.toContain(secret);
  });

  it('reads the new layout as labelled fields: hidden labels skipped, required marks stripped, phone split', async () => {
    const { page } = await openFixture('/greenhouse/job-boards.html');
    const main = await scan(page, sections.main);
    expect(main.map(({ label, control, required }) => ({ label, control, required }))).toEqual([
      { label: 'First Name', control: 'text', required: true },
      { label: 'Last Name', control: 'text', required: true },
      { label: 'Preferred First Name', control: 'text', required: false },
      { label: 'Email', control: 'text', required: true },
      { label: 'Country', control: 'combobox', required: true },
      { label: 'Phone', control: 'text', required: true },
      { label: 'Location (City)', control: 'location', required: true },
      { label: 'Resume/CV', control: 'file', required: true },
      { label: 'Cover Letter', control: 'file', required: false },
    ]);
    const questions = await scan(page, sections.questions);
    expect(questions.map(({ label }) => label)).toEqual([
      'LinkedIn Profile', 'Website', 'Are you legally authorized to work in the United States?', 'Why do you want to work here?',
    ]);
    expect((await scan(page, sections.voluntary, true)).map(({ label }) => label))
      .toEqual(['Gender', 'Are you Hispanic/Latino?', 'Veteran Status']);
    expect((await scan(page, sections.allVoluntary, true)).map(({ label }) => label))
      .toEqual(['Gender', 'Are you Hispanic/Latino?', 'Race', 'Veteran Status']);
  });

  it('verifies the location by the picker\'s shown value, and the resume by the exact file name', async () => {
    const { page } = await openFixture('/greenhouse/job-boards.html');
    const guard = dryRunGuard();
    const ctx = { guard, step: 'contact' };
    const profile = await loadedProfile();
    const blocks = await scan(page, sections.main);
    const byKey = (key: string) => blocks.find((block) => block.key === key)!;
    expect((await fillBlock(ctx, byKey('location city'), profile as never))).toEqual({
      status: expect.objectContaining({ status: 'filled' }),
    });
    expect((await fillBlock(ctx, byKey('resume cv'), profile as never))).toEqual({
      status: expect.objectContaining({ status: 'filled' }),
    });
    expect(await page.locator('.file-upload__name').first().innerText()).toBe('resume.pdf');
    // "Accepted file types: pdf" is on show before and after, yet only the name confirms the upload.
    expect(await page.locator('.file-upload__name').nth(1).innerText()).toBe('');
  });

  it('reports a resume the page never shows as a mismatch', async () => {
    const { page } = await openFixture('/greenhouse/job-boards.html');
    await page.evaluate("document.querySelector('.file-upload__name').remove()");
    const blocks = await scan(page, sections.main);
    const resume = blocks.find((block) => block.key === 'resume cv')!;
    const filled = await fillBlock({ guard: dryRunGuard(), step: 'contact' }, resume, await loadedProfile() as never);
    expect(filled).toEqual({ status: expect.objectContaining({ status: 'mismatch' }) });
  });

  it('asks for a required Country the profile cannot answer, and an unknown required question', async () => {
    const stopped = await cli(deps(boardsExtra()), [boardsExtra()]);
    expect(stopped.code).toBe(10);
    expect(stopped.result['pendingQuestions']).toEqual([
      expect.objectContaining({ key: 'country', type: 'select', required: true }),
      expect.objectContaining({ key: 'favourite colour', type: 'text', required: true }),
    ]);
  });

  it('refuses the Submit button of the new layout in dry-run', async () => {
    const { page } = await openFixture('/greenhouse/job-boards.html');
    await expect(dryRunGuard()(page.locator('.application--submit button[type=submit]'), { kind: 'click' }))
      .rejects.toBeInstanceOf(GuardStop);
    expect(await page.evaluate('window.__fixture.clicks')).toEqual([]);
  });

  it('confirms the new layout, and still reports a page with neither layout as not recognized', async () => {
    const { page } = await openFixture('/greenhouse/job-boards.html');
    expect(await driver.confirm(page)).toBe(true);
    await page.evaluate("document.querySelectorAll('.application--questions').forEach((block) => block.remove())");
    const run = async () => { for await (const result of driver.steps({ page, guard: dryRunGuard(), profile: await storedProfile() } as unknown as RunContext)) void result; };
    await expect(run()).rejects.toThrow(/not recognized/);
  });
});
