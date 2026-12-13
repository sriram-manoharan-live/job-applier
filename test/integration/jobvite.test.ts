import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { launchBrowser } from '../../src/browser/launcher.ts';
import { createActionGuard, GuardStop } from '../../src/browser/guard.ts';
import { commandRegistry } from '../../src/cli/commands/index.ts';
import { createResumeCommand } from '../../src/cli/commands/resume.ts';
import { createRunCommand } from '../../src/cli/commands/run.ts';
import { main } from '../../src/cli/main.ts';
import { detect } from '../../src/detect/index.ts';
import jobvite from '../../src/drivers/jobvite/index.ts';
import { loadDriver, loadDrivers } from '../../src/drivers/registry.ts';
import { run, type EngineDeps } from '../../src/engine/run.ts';
import { parseProfile } from '../../src/profile/index.ts';
import { createHttpClient } from '../../src/net/index.ts';
import { resolve } from '../../src/resolve/index.ts';
import { applicationId, ApplicationStore } from '../../src/state/index.ts';
import { ensureHome } from '../../src/home/layout.ts';
import type { AtsTarget, RunContext } from '../../src/types.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { useFixtureServer } from '../support/use-fixture-server.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';

const server = useFixtureServer();
const { newPage } = useFixtureBrowser(server);

const secrets = ['Zebulon', 'Quillfeather', 'zeb@quill.example', '555-0199', 'Suite 9', 'Springfield'];
const hostedUrl = (query = '') => server().url(`/jobvite/apply.html${query}`);
const target = (applyUrl = hostedUrl()): AtsTarget => ({ ats: 'jobvite', tenant: 'opentrons', jobId: 'job1', applyUrl });
// The ID follows the job, not the URL, so it can be had before the server is up.
const appId = applicationId({ ats: 'jobvite', jobId: 'job1' });

const profileData = (overrides: Record<string, unknown> = {}) => syntheticProfile({
  dummy: true,
  person: { firstName: 'Zebulon', lastName: 'Quillfeather' },
  contact: { email: 'zeb@quill.example', phone: '+1 212 555-0199' },
  address: { line1: 'Suite 9', city: 'Springfield', state: 'New York', postalCode: '10001', country: 'Canada' },
  links: { linkedin: 'https://linkedin.example.com/in/zq', website: 'https://zq.example.com' },
  workAuthorization: { authorizedUS: true, requiresSponsorship: false },
  voluntary: { gender: 'Decline', race: 'Decline to answer', hispanicLatino: 'Decline', veteran: 'Decline', disability: 'Decline' },
  answers: { 'why do you want to work here': 'The robots.', 'i agree to receive text messages': true },
  ...overrides,
});

let home: string;
const profilePath = () => path.join(home, 'profile.json');
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'ja-jobvite-'));
  vi.stubEnv('JOB_APPLIER_HOME', home);
  await writeFile(profilePath(), JSON.stringify(profileData()), { mode: 0o600 });
  await writeFile(path.join(home, 'resume.pdf'), '%PDF-1.4 fake', { mode: 0o600 });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

function engineDeps(overrides: Partial<EngineDeps> = {}) {
  return {
    resolve: vi.fn<EngineDeps['resolve']>(async () => target()),
    getJobHints: vi.fn<EngineDeps['getJobHints']>(async () => ({ open: 'unknown' as const, expectedQuestions: [] })),
    detect: vi.fn<EngineDeps['detect']>(detect),
    acquireLock: vi.fn<EngineDeps['acquireLock']>(async () => async () => undefined),
    ...overrides,
  };
}

async function apply(deps: Partial<EngineDeps>, data: Record<string, unknown> = profileData(), input = 'https://x.example.com/') {
  return run(input, {
    until: 'review', mode: 'dry-run', headless: true, profile: parseProfile(data, profilePath()),
  }, deps);
}

async function stored(id = appId) {
  return (await new ApplicationStore(await ensureHome(home)).load(id))!;
}
const statuses = async () => Object.fromEntries((await stored()).fields.map((field) => [field.key, field.status]));
const posts = () => server().requests.filter((request) => request.method === 'POST');

describe('the Jobvite driver', () => {
  it('is discovered by the registry and recognizes only hosted Jobvite URLs', async () => {
    expect([...(await loadDrivers()).keys()]).toContain('jobvite');
    const driver = (await loadDriver('jobvite'))!;
    expect(driver.matches(new URL('https://jobs.jobvite.com/opentrons/job/job1/apply'))).toBe(true);
    expect(driver.matches(new URL('https://jobs.lever.co/opentrons/job1'))).toBe(false);
    expect(driver.verificationSenders).toEqual([]);
  });

  it('fills the hosted form to review, uploads the resume and never sends the application', async () => {
    const run = await apply(engineDeps());
    expect(run).toMatchObject({ kind: 'review', step: 'review', appId });
    expect(await statuses()).toEqual({
      'first name': 'filled', 'last name': 'filled', email: 'filled', phone: 'filled',
      address: 'filled', city: 'filled', state: 'filled', 'zip postal code': 'filled', country: 'filled',
      'linkedin profile': 'filled', website: 'filled', resume: 'filled', 'cover letter': 'skipped',
      'are you legally authorized to work in the united states': 'filled',
      'will you now or in the future require sponsorship': 'filled',
      'why do you want to work here': 'filled', 'i agree to receive text messages': 'filled',
      gender: 'filled', 'race ethnicity': 'filled', 'are you hispanic latino': 'filled',
      'veteran status': 'filled', 'disability status': 'filled',
    });
    expect(await stored()).toMatchObject({
      completedSteps: ['details', 'questions', 'voluntary'], lastResult: { status: 'review', step: 'review' },
    });
    expect(posts()).toEqual([]);
    const log = await readFile(path.join(home, 'applications', appId, 'steps.log'), 'utf8');
    expect(log).not.toContain('browser-action');
    for (const secret of secrets) expect(log + JSON.stringify(await stored())).not.toContain(secret);
  });

  it('reads the field values back from the page', async () => {
    const page = await newPage();
    await page.goto(hostedUrl());
    const guard = createActionGuard({ mode: 'dry-run', logger: { warn: () => undefined }, dangerousActions: jobvite.dangerousActions });
    const context: RunContext = {
      page, guard, target: target(), mode: 'dry-run', appId, profile: parseProfile(profileData(), profilePath()),
    };
    const results = [];
    for await (const result of jobvite.steps(context)) results.push(result.kind);
    expect(results).toEqual(['filled', 'filled', 'filled', 'review']);
    expect(await page.locator('#first').inputValue()).toBe('Zebulon');
    expect(await page.locator('#state').inputValue()).toBe('NY');
    expect(await page.locator('#country').inputValue()).toBe('CA');
    expect(await page.locator('#gender').inputValue()).toBe('x');
    expect(await page.locator('input[name="hispanic"][value="x"]').isChecked()).toBe(true);
    expect(await page.locator('input[name="authorized"][value="yes"]').isChecked()).toBe(true);
    expect(await page.locator('#sponsor').inputValue()).toBe('no');
    expect(await page.locator('#texts').isChecked()).toBe(true);
    expect(await page.getByTestId('resume-name').textContent()).toBe('resume.pdf');
  });

  it('skips what the profile cannot give instead of guessing', async () => {
    const data = profileData({
      voluntary: { gender: '', race: 'Martian', hispanicLatino: 'Decline', veteran: 'Decline', disability: 'Decline' },
      answers: { 'why do you want to work here': ['a', 'b'], 'i agree to receive text messages': 'sure' },
    });
    expect((await apply(engineDeps(), data)).kind).toBe('review');
    expect(await statuses()).toMatchObject({
      gender: 'skipped', 'race ethnicity': 'skipped', 'why do you want to work here': 'filled',
      'i agree to receive text messages': 'skipped', 'cover letter': 'skipped',
    });
    const boolean = profileData({ answers: { 'why do you want to work here': true } });
    expect((await apply(engineDeps(), boolean)).kind).toBe('review');
    expect(await statuses()).toMatchObject({ 'why do you want to work here': 'skipped', 'i agree to receive text messages': 'skipped' });
  });

  it('skips an optional question nobody answered', async () => {
    const run = await apply(engineDeps({ resolve: async () => target(hostedUrl('?notes=1')) }), profileData({ answers: {} }));
    expect(run).toMatchObject({ kind: 'review' });
    expect(await statuses()).toMatchObject({
      'anything else we should know': 'skipped', 'why do you want to work here': 'skipped',
      'i agree to receive text messages': 'skipped',
    });
  });

  it('reports a resume file that cannot be attached', async () => {
    const page = await newPage();
    await page.goto(hostedUrl());
    const guard = createActionGuard({ mode: 'dry-run', logger: { warn: () => undefined } });
    const context: RunContext = {
      page, guard, target: target(), mode: 'dry-run', appId,
      profile: parseProfile(profileData({ resume: 'missing.pdf' }), profilePath()),
    };
    const first = await jobvite.steps(context)[Symbol.asyncIterator]().next();
    expect(first.value).toMatchObject({ kind: 'filled', step: 'details' });
    expect((first.value as { fields: { key: string; status: string }[] }).fields)
      .toContainEqual(expect.objectContaining({ key: 'resume', status: 'mismatch' }));
  });

  it('stops with exit 10 for an unknown required question, then resumes to review', async () => {
    // The engine stores the apply URL without its query, so a resumed run needs a path that always has it.
    const page = await readFile(new URL('../fixtures/jobvite/apply.html', import.meta.url), 'utf8');
    server().route('GET', '/jobvite/unknown.html', (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page.replace('id="jv-extra" hidden', 'id="jv-extra"'));
    });
    const deps = engineDeps({ resolve: async () => target(server().url('/jobvite/unknown.html')) });
    const out = { write: vi.fn<(text: string) => void>() };
    const err = { write: vi.fn<(text: string) => void>() };
    const registry = { ...commandRegistry, apply: createRunCommand('review', deps), resume: createResumeCommand(deps) };
    const cli = async (args: string[]) => {
      out.write.mockClear();
      err.write.mockClear();
      const code = await main([...args, '--json', '--headless', '--profile', profilePath()], out, err, { registry });
      return { code, stdout: out.write.mock.calls.join(''), stderr: err.write.mock.calls.join('') };
    };
    const question = {
      key: 'how did you hear about this job', label: 'How did you hear about this job?', type: 'select',
      options: ['Job board', 'Employee referral', 'Career event'], required: true,
    };

    const first = await cli(['https://x.example.com/']);
    expect(first.stdout + first.stderr).toContain('needs-input');
    expect(first.code).toBe(10);
    expect(JSON.parse(first.stdout)).toMatchObject({ appId, status: 'needs-input', step: 'questions', pendingQuestions: [question] });
    expect(await stored()).toMatchObject({ currentStep: 'questions', completedSteps: ['details'], pendingQuestions: [question] });
    for (const secret of secrets) expect(first.stdout + first.stderr).not.toContain(secret);

    const answers = path.join(home, 'answers.json');
    await writeFile(answers, JSON.stringify({ [question.key]: 'Employee referral' }), { mode: 0o600 });
    const second = await cli(['resume', appId, '--answers', answers]);
    expect(second.code).toBe(0);
    expect(JSON.parse(second.stdout)).toMatchObject({ appId, status: 'review', step: 'review' });
    expect(await statuses()).toMatchObject({ [question.key]: 'filled' });
    expect(JSON.parse(await readFile(profilePath(), 'utf8')).answers[question.key]).toBe('Employee referral');
    expect(posts()).toEqual([]);
  });

  it('fills inside the embed fixture\'s iframe when the company page loaded the form', async () => {
    const found = vi.fn<EngineDeps['detect']>(detect);
    const embed = server().url('/jobvite/embed.html?p=job/job1/apply');
    const run = await apply(engineDeps({ detect: found, resolve: async () => target(embed) }));
    expect(run).toMatchObject({ kind: 'review', step: 'review' });
    expect(found).toHaveReturnedWith(expect.any(Promise));
    expect(await found.mock.results[0]!.value).toMatchObject({ kind: 'detected', ats: 'jobvite', via: 'frame' });
    // Every field the hosted page fills is read and filled through the frame, under the same keys.
    const hostedStatuses = await statuses();
    await apply(engineDeps());
    expect(hostedStatuses).toEqual(await statuses());
    expect(Object.values(hostedStatuses).filter((status) => status === 'filled')).toHaveLength(21);
    expect(posts()).toEqual([]);
  });

  it('writes the values into the iframe, not the company page', async () => {
    const page = await newPage();
    await page.goto(server().url('/jobvite/embed.html?p=job/job1/apply'));
    const frame = await (await page.waitForSelector('iframe')).contentFrame();
    await frame!.waitForSelector('form[name="scopeData.applyForm"]');
    const guard = createActionGuard({ mode: 'dry-run', logger: { warn: () => undefined }, dangerousActions: jobvite.dangerousActions });
    const context: RunContext = {
      page, frame: frame!, guard, target: target(), mode: 'dry-run', appId, profile: parseProfile(profileData(), profilePath()),
    };
    const results = [];
    for await (const result of jobvite.steps(context)) results.push(result.kind);
    expect(results).toEqual(['filled', 'filled', 'filled', 'review']);
    expect(page.frames()).toContain(frame);
    expect(await frame!.locator('#first').inputValue()).toBe('Zebulon');
    expect(await frame!.locator('#sponsor').inputValue()).toBe('no');
    expect(await frame!.getByTestId('resume-name').textContent()).toBe('resume.pdf');
    // The cookie banner of the company page is left alone: it is not the driver's to dismiss.
    expect(await page.locator('#onetrust-banner-sdk').isVisible()).toBe(true);
  });

  it('asks for a required field the profile leaves empty, then fills it from the saved answer', async () => {
    const html = await readFile(new URL('../fixtures/jobvite/apply.html', import.meta.url), 'utf8');
    server().route('GET', '/jobvite/website.html', (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        .end(html.replace('<label for="website" class="jv-form-field-label">Website</label>', '<label for="website" class="jv-form-field-label">Website <span class="jv-required-label">*</span></label>'));
    });
    const stepsWith = async (data: Record<string, unknown>) => {
      const page = await newPage();
      await page.goto(server().url('/jobvite/website.html'));
      const guard = createActionGuard({ mode: 'dry-run', logger: { warn: () => undefined } });
      const context: RunContext = { page, guard, target: target(), mode: 'dry-run', appId, profile: parseProfile(data, profilePath()) };
      const results = [];
      for await (const result of jobvite.steps(context)) results.push(result);
      return { page, results };
    };

    const links = { linkedin: 'https://linkedin.example.com/in/zq' };
    const missing = await stepsWith(profileData({ links }));
    expect(missing.results.map(({ kind }) => kind)).toEqual(['filled', 'needs-input']);
    expect(missing.results[1]).toMatchObject({
      step: 'questions', questions: [{ key: 'website', label: 'Website', type: 'text', required: true }],
    });

    const answered = await stepsWith(profileData({ links, answers: { website: 'https://zq.example.com' } }));
    expect(answered.results.map(({ kind }) => kind)).toEqual(['filled', 'filled', 'filled', 'review']);
    expect(await answered.page.locator('#website').inputValue()).toBe('https://zq.example.com');
  });

  it('asks again for a required question whose saved answer fits none of its options', async () => {
    const page = await newPage();
    await page.goto(hostedUrl('?unknown=1'));
    const guard = createActionGuard({ mode: 'dry-run', logger: { warn: () => undefined } });
    const data = profileData({ answers: { 'how did you hear about this job': 'Billboard' } });
    const context: RunContext = { page, guard, target: target(), mode: 'dry-run', appId, profile: parseProfile(data, profilePath()) };
    const results = [];
    for await (const result of jobvite.steps(context)) results.push(result);
    expect(results.map(({ kind }) => kind)).toEqual(['filled', 'needs-input']);
    expect(results[1]).toMatchObject({ questions: [{ key: 'how did you hear about this job', required: true }] });
  });

  /** Serves the hosted page with `edit` applied at `route`, and runs the driver's steps on it. */
  const stepsOn = async (route: string, edit: (html: string) => string, data: Record<string, unknown>) => {
    const html = await readFile(new URL('../fixtures/jobvite/apply.html', import.meta.url), 'utf8');
    server().route('GET', route, (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(edit(html));
    });
    const page = await newPage();
    await page.goto(server().url(route));
    const guard = createActionGuard({ mode: 'dry-run', logger: { warn: () => undefined } });
    const context: RunContext = { page, guard, target: target(), mode: 'dry-run', appId, profile: parseProfile(data, profilePath()) };
    const results = [];
    for await (const result of jobvite.steps(context)) results.push(result);
    return { page, results };
  };
  const keysOf = (result: unknown) => (result as { fields: { key: string; status: string }[] }).fields
    .map(({ key, status }) => `${key}: ${status}`);

  it('asks the follow-up question an answer reveals, then fills it from the saved answer', async () => {
    const authorization = { authorizedUS: true, requiresSponsorship: true };
    const asked = await stepsOn('/jobvite/visa.html', (html) => html, profileData({ workAuthorization: authorization }));
    expect(asked.results.map(({ kind }) => kind)).toEqual(['filled', 'needs-input']);
    expect(asked.results[1]).toMatchObject({
      questions: [{ key: 'which visa type do you hold', type: 'select', options: ['H-1B', 'O-1'], required: true }],
    });

    const answers = { ...profileData().answers as object, 'which visa type do you hold': 'O-1' };
    const answered = await stepsOn('/jobvite/visa.html', (html) => html, profileData({ workAuthorization: authorization, answers }));
    expect(answered.results.map(({ kind }) => kind)).toEqual(['filled', 'filled', 'filled', 'review']);
    expect(keysOf(answered.results[1])).toContain('which visa type do you hold: filled');
    expect(await answered.page.locator('#visa').inputValue()).toBe('o1');
  });

  it('fills a mapped question from the answer saved when its profile value did not fit', async () => {
    const key = 'are you legally authorized to work in the united states';
    const citizen = (html: string) => html.replace('value="yes" required> Yes', 'value="yes" required> US Citizen')
      .replace('value="no"> No</label>\n      </fieldset>', 'value="no"> Visa holder</label>\n      </fieldset>');
    const asked = await stepsOn('/jobvite/citizen.html', citizen, profileData());
    expect(asked.results[1]).toMatchObject({ kind: 'needs-input', questions: [{ key, options: ['US Citizen', 'Visa holder'] }] });

    const answers = { ...profileData().answers as object, [key]: 'US Citizen' };
    const answered = await stepsOn('/jobvite/citizen.html', citizen, profileData({ answers }));
    expect(answered.results.map(({ kind }) => kind)).toEqual(['filled', 'filled', 'filled', 'review']);
    expect(await answered.page.locator('input[name="authorized"][value="yes"]').isChecked()).toBe(true);
  });

  it('shows a required upload it has no file for at review instead of asking for it', async () => {
    const wording = (html: string) => html.replace('>Add Resume<', '>Add Writing Sample<');
    const run = await stepsOn('/jobvite/uploads.html', wording, profileData());
    expect(run.results.map(({ kind }) => kind)).toEqual(['filled', 'filled', 'filled', 'review']);
    expect(keysOf(run.results[0])).toEqual(expect.arrayContaining(['writing sample: skipped', 'cover letter: skipped']));
  });

  // SRI-94: on the live page `form.jv-form` is the empty "paste your resume" box, and the real form has no class.
  it('ignores the empty paste forms and finds the real form (the Opentrons "no fields" failure)', async () => {
    const run = await stepsOn('/jobvite/live-shape.html', (html) => html, profileData());
    expect(run.results.map(({ kind }) => kind)).toEqual(['filled', 'filled', 'filled', 'review']);
    expect(await run.page.locator('form.jv-form').count()).toBe(1);
    expect(await run.page.locator('form.jv-form textarea').inputValue()).toBe('');
    expect(await run.page.locator('#first').inputValue()).toBe('Zebulon');
  });

  it('is not fooled by a page that has only the paste forms', async () => {
    const pasteOnly = (html: string) => html.replace(/<form name="scopeData[^]*?<\/form>/, '');
    await expect(stepsOn('/jobvite/paste-only.html', pasteOnly, profileData())).rejects.toThrow('application form was not found');
  });

  it('attaches the resume through its hidden input without opening the Select menu', async () => {
    const run = await stepsOn('/jobvite/menu.html', (html) => html, profileData());
    expect(keysOf(run.results[0])).toEqual(expect.arrayContaining(['resume: filled', 'cover letter: skipped']));
    expect(await run.page.getByTestId('resume-name').textContent()).toBe('resume.pdf');
    expect(await run.page.getByTestId('cover-name').textContent()).toBe('');
    expect(await run.page.evaluate(() => (globalThis as unknown as { menuClicks: number }).menuClicks)).toBe(0);
  });

  it('reports the resume as a mismatch when the page never lists the file', async () => {
    const silent = (html: string) => html.replace('<script src="shims/form.js"></script>', '');
    const run = await stepsOn('/jobvite/silent.html', silent, profileData());
    expect(keysOf(run.results[0])).toContain('resume: mismatch');
  });

  it('chooses a radio whose input the page does not render by clicking its label', async () => {
    const run = await stepsOn('/jobvite/hidden-radio.html', (html) => html, profileData());
    const radio = run.page.locator('input[name="authorized"][value="yes"]');
    expect(await radio.isVisible()).toBe(false);
    expect(await radio.isChecked()).toBe(true);
    expect(keysOf(run.results[0])).toContain('are you legally authorized to work in the united states: filled');
  });

  it('ignores radio option labels and button inputs when reading a field', async () => {
    const odd = (html: string) => html
      .replace('<legend class="jv-form-field-legend">Are you Hispanic/Latino?</legend>', '<span>Are you Hispanic/Latino?</span>')
      .replace('<input id="website" name="website" type="url">', '<input id="website" name="website" type="url"><input type="button" value="Clear">');
    const run = await stepsOn('/jobvite/odd.html', odd, profileData());
    expect(run.results.map(({ kind }) => kind)).toEqual(['filled', 'filled', 'filled', 'review']);
    const keys = run.results.slice(0, 3).flatMap(keysOf);
    expect(keys).toContain('website: filled');
    expect(keys.filter((entry) => entry.startsWith('yes'))).toEqual([]);
  });

  it('fails loudly for a required control without a label and for a form without fields', async () => {
    const unlabeled = (html: string) => html.replace(/<legend class="jv-form-field-legend">Are you legally authorized[^]*?<\/legend>/, '<span>Authorized?</span>');
    await expect(stepsOn('/jobvite/unlabeled.html', unlabeled, profileData())).rejects.toThrow('required Jobvite field has no label');
    const empty = (html: string) => html
      .replace(/(<form name="scopeData[^>]*>)[^]*<\/form>/, '$1<div class="jv-form-field"><label class="jv-form-field-label">Note</label></div></form>')
      .replace(/<section class="jv-apply-section" id="attachResume">[^]*?<\/section>/, '');
    await expect(stepsOn('/jobvite/empty.html', empty, profileData())).rejects.toThrow('no fields to fill');
  });

  it('keeps every later field on its own control when a follow-up question appears', async () => {
    const run = await stepsOn('/jobvite/stable.html', (html) => html, profileData({ workAuthorization: { authorizedUS: true, requiresSponsorship: true }, answers: { ...profileData().answers as object, 'which visa type do you hold': 'H-1B' } }));
    expect(run.results.map(({ kind }) => kind)).toEqual(['filled', 'filled', 'filled', 'review']);
    expect(await run.page.locator('#visa').inputValue()).toBe('h1b');
    expect(await run.page.locator('#why').inputValue()).toBe('The robots.');
    expect(await run.page.locator('#texts').isChecked()).toBe(true);
    expect(await run.page.locator('#gender').inputValue()).toBe('x');
  });

  it('never attaches the resume to a document whose label only mentions it', async () => {
    const mention = (html: string) => html.replace('>Add Cover Letter<', '>Add Cover letter (not your resume)<');
    const run = await stepsOn('/jobvite/mention.html', mention, profileData());
    expect(keysOf(run.results[0])).toEqual(expect.arrayContaining(['resume: filled', 'cover letter not your resume: skipped']));
    expect(await run.page.getByTestId('resume-name').textContent()).toBe('resume.pdf');
  });

  // SRI-94 coverage: the upload section's edges (no cover-letter section or input, no resume heading text).
  it('reads the resume alone when the page has no cover-letter section or no input for it', async () => {
    const noSection = await stepsOn('/jobvite/no-cover.html', (html) => html.replace('class="jv-additional-files jv-apply-section"', 'class="other"'), profileData());
    expect(keysOf(noSection.results[0])).toContain('resume: filled');
    expect(keysOf(noSection.results[0]).some((key) => key.startsWith('cover letter'))).toBe(false);
    const noInput = await stepsOn('/jobvite/no-cover-input.html', (html) => html.replace('id="file-input-1" class="jv-file-input" type="file"', 'id="file-input-1" type="text"'), profileData());
    expect(keysOf(noInput.results[0])).toContain('resume: filled');
    expect(keysOf(noInput.results[0]).some((key) => key.startsWith('cover letter'))).toBe(false);
  });

  it('leaves an upload with no name alone', async () => {
    const nameless = (html: string) => html.replace('>Add Resume<span class="jv-required-label">*</span>', '><span></span>');
    const run = await stepsOn('/jobvite/nameless.html', nameless, profileData());
    expect(keysOf(run.results[0]).some((key) => key.startsWith('resume'))).toBe(false);
  });

  it('fills a resume question inside the form from its own file input', async () => {
    const inline = (html: string) => html.replace('<h2>Personal Information</h2>', `<h2>Personal Information</h2>
      <div class="jv-form-field"><label class="jv-form-field-label">Upload your CV</label><input id="inline-cv" type="file"><ul class="jv-file-list"></ul></div>`);
    const run = await stepsOn('/jobvite/inline-cv.html', inline, profileData());
    expect(keysOf(run.results[0]).some((key) => key.startsWith('upload your cv'))).toBe(true);
  });

  it('asks for an unknown question marked required on its wrapper', async () => {
    const marked = (html: string) => html.replace('<div class="jv-form-field" id="jv-notes" hidden>', '<div class="jv-form-field jv-required" id="jv-notes">');
    const run = await stepsOn('/jobvite/marked.html', marked, profileData());
    expect(run.results.map(({ kind }) => kind)).toEqual(['filled', 'needs-input']);
    expect(run.results[1]).toMatchObject({ questions: [{ key: 'anything else we should know', required: true }] });
  });

  it('prefers the current profile value over an older saved answer for a mapped question', async () => {
    const key = 'are you legally authorized to work in the united states';
    const run = await stepsOn('/jobvite/stale.html', (html) => html, profileData({ answers: { ...profileData().answers as object, [key]: 'No' } }));
    expect(run.results.map(({ kind }) => kind)).toEqual(['filled', 'filled', 'filled', 'review']);
    expect(await run.page.locator('input[name="authorized"][value="yes"]').isChecked()).toBe(true);
  });

  it('does not give the resume to a document field that tells the candidate not to upload it', async () => {
    const warned = (html: string) => html.replace('>Add Cover Letter<', '>Add Additional documents (do not upload your resume)<');
    const run = await stepsOn('/jobvite/warned.html', warned, profileData());
    expect(keysOf(run.results[0]).find((entry) => entry.startsWith('additional documents'))).toMatch(/: skipped$/);
  });

  it('resolves the company-site embed to the hosted page and fills it to review', async () => {
    const html = await readFile(new URL('../fixtures/jobvite/embed.html', import.meta.url), 'utf8');
    const client = createHttpClient({ fetch: async () => new Response(html, { headers: { 'content-type': 'text/html' } }) });
    const resolved = await resolve('https://careers.example.com/jobs?p=job/job1/apply', client);
    expect(resolved).toEqual({
      ats: 'jobvite', tenant: 'opentrons', jobId: 'job1', applyUrl: 'https://jobs.jobvite.com/opentrons/job/job1/apply',
    });

    // The hosted URL is served by the fixture server: nothing reaches the real site.
    const hosted = vi.fn<EngineDeps['launch']>(async (options) => {
      const browser = await launchBrowser(options);
      await browser.context.route('https://jobs.jobvite.com/**', async (route) => {
        const rest = new URL(route.request().url()).pathname.replace('/opentrons/job/job1/', '');
        const page = await fetch(server().url(`/jobvite/${rest === 'apply' ? 'apply.html' : rest}`));
        await route.fulfill({ status: page.status, contentType: page.headers.get('content-type') ?? 'text/plain', body: Buffer.from(await page.arrayBuffer()) });
      });
      return browser;
    });
    const run = await apply(engineDeps({ launch: hosted, resolve: async () => resolved as AtsTarget }));
    expect(run).toMatchObject({ kind: 'review', step: 'review' });
    expect(Object.values(await statuses()).filter((status) => status === 'filled')).toHaveLength(21);
    expect(posts()).toEqual([]);
  });

  it('refuses the send control in dry-run through its dangerous-action matcher', async () => {
    const page = await newPage();
    await page.setContent('<form><button type="button">Apply now for Opentrons</button></form>');
    const guard = createActionGuard({ mode: 'dry-run', logger: { warn: () => undefined }, dangerousActions: jobvite.dangerousActions });
    await expect(guard(page.getByRole('button'), { kind: 'click' })).rejects.toMatchObject({
      constructor: GuardStop, actionClass: 'submit',
    });
  });

  it('fails loudly when the form is missing instead of filling silently', async () => {
    const page = await newPage();
    await page.setContent('<main>Nothing here</main>');
    const guard = createActionGuard({ mode: 'dry-run', logger: { warn: () => undefined } });
    const context: RunContext = {
      page, guard, target: target(), mode: 'dry-run', appId, profile: parseProfile(profileData(), profilePath()),
    };
    await expect(jobvite.steps(context)[Symbol.asyncIterator]().next()).rejects.toThrow('application form was not found');
  });
});
