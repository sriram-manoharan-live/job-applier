import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { launchBrowser } from '../../src/browser/launcher.ts';
import { commandRegistry } from '../../src/cli/commands/index.ts';
import { createResumeCommand } from '../../src/cli/commands/resume.ts';
import { createRunCommand } from '../../src/cli/commands/run.ts';
import { main } from '../../src/cli/main.ts';
import { loadDriver } from '../../src/drivers/registry.ts';
import type { EngineDeps } from '../../src/engine/run.ts';
import { ensureHome } from '../../src/home/layout.ts';
import { applicationId, ApplicationLockBusy, ApplicationStore } from '../../src/state/index.ts';
import type { AtsDriver, AtsTarget, RunContext } from '../../src/types.ts';
import { fakeDriver, noticeOptions } from '../fixtures/fake-driver/driver.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';

const secrets = ['Zebulon', 'Quillfeather', 'zeb@quill.example', '555-0199'];
const url = () => `${inject('fixtureOrigin')}/generic/form.html`;
const target = (jobId = '1'): AtsTarget => ({ ats: 'greenhouse', boardToken: 'acme', jobId, applyUrl: url() });
const appId = applicationId(target());

let home: string;
const profilePath = () => path.join(home, 'profile.json');
const profile = async () => JSON.parse(await readFile(profilePath(), 'utf8')) as { answers?: Record<string, unknown> };
const appFile = (name: string) => path.join(home, 'applications', appId, name);
const state = async () => JSON.parse(await readFile(appFile('state.json'), 'utf8')) as Record<string, unknown>;

beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'ja-resume-'));
  vi.stubEnv('JOB_APPLIER_HOME', home);
  await writeFile(profilePath(), JSON.stringify(syntheticProfile({
    dummy: true,
    person: { firstName: 'Zebulon', lastName: 'Quillfeather' },
    contact: { email: 'zeb@quill.example', phone: '+1 212 555-0199' },
    answers: {},
  })), { mode: 0o600 });
  await writeFile(path.join(home, 'resume.pdf'), '%PDF-1.4 fake', { mode: 0o600 });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

/** The needs-input fake driver, noting what each run was told to resume. */
function watched(resumes: RunContext['resume'][]): AtsDriver {
  const driver = fakeDriver('needs-input');
  return { ...driver, steps: (context) => { resumes.push(context.resume); return driver.steps(context); } };
}

function setup(driver: AtsDriver = fakeDriver('needs-input'), jobId = '1') {
  const fixtures = fileURLToPath(new URL('../fixtures/fake-driver/', import.meta.url));
  return {
    resolve: vi.fn<EngineDeps['resolve']>(async () => target(jobId)),
    getJobHints: vi.fn<EngineDeps['getJobHints']>(async () => ({ open: 'unknown' as const, expectedQuestions: [] })),
    detect: vi.fn<EngineDeps['detect']>(async (page) =>
      ({ kind: 'detected', ats: 'greenhouse', via: 'page', frame: page.mainFrame() })),
    loadDriver: vi.fn<EngineDeps['loadDriver']>(async (ats) => await loadDriver(ats, fixtures) && driver),
    acquireLock: vi.fn<EngineDeps['acquireLock']>(async () => async () => undefined),
    launch: vi.fn<EngineDeps['launch']>(launchBrowser),
  };
}

async function cli(deps: Partial<EngineDeps>, args: string[], typed?: string) {
  const out = { write: vi.fn<(text: string) => void>() };
  const err = { write: vi.fn<(text: string) => void>() };
  const input = new PassThrough();
  input.end(typed ?? '');
  const registry = { ...commandRegistry, apply: createRunCommand('review', deps), resume: createResumeCommand(deps) };
  const code = await main([...args, '--json', '--headless', '--profile', profilePath()], out, err,
    { registry, io: { input, isTTY: typed !== undefined } });
  const stderr = err.write.mock.calls.map(([text]) => text).join('');
  const stdout = out.write.mock.calls.map(([text]) => text).join('');
  return { code, stdout, stderr, result: JSON.parse(stdout) as Record<string, unknown> };
}

async function answersFile(answers: unknown) {
  const file = path.join(home, 'answers.json');
  await writeFile(file, JSON.stringify(answers), { mode: 0o600 });
  return file;
}

const question = { key: 'notice period', label: 'Notice period', type: 'select', options: noticeOptions, required: true };

describe('needs-input and resume', () => {
  it('stops with exit 10, listing the question without profile values', async () => {
    const run = await cli(setup(), [url()]);
    expect(run.code).toBe(10);
    expect(run.result).toMatchObject({ appId, status: 'needs-input', step: 'questions', pendingQuestions: [question] });
    for (const secret of secrets) expect(run.stdout + run.stderr).not.toContain(secret);
    expect(await state()).toMatchObject({ currentStep: 'questions', completedSteps: ['contact'], pendingQuestions: [question] });
  });

  it('saves an answers file, continues from the same step to review, and reuses the answer later', async () => {
    await cli(setup(), [url()]);
    const resumes: RunContext['resume'][] = [];
    const run = await cli(setup(watched(resumes)), ['resume', appId, '--answers', await answersFile({ 'Notice period': 'one month' })]);
    expect(run.code).toBe(0);
    expect(run.result).toMatchObject({ appId, status: 'review', step: 'review' });
    expect((await profile()).answers).toEqual({ 'notice period': 'One month' });
    expect(resumes).toEqual([{ step: 'questions', completedSteps: ['contact'] }]);
    expect(await state()).toMatchObject({
      completedSteps: ['contact', 'questions', 'details'], pendingQuestions: [], lastResult: { status: 'review' },
    });
    expect(run.stdout + run.stderr).not.toContain('One month');

    const second = await cli(setup(fakeDriver('needs-input'), '2'), [url()]);
    expect(second.code).toBe(0);
    expect(second.result).toMatchObject({ status: 'review' });
    expect(second.result).not.toHaveProperty('pendingQuestions');
  });

  it('prompts on a terminal, asking again after an invalid choice', async () => {
    await cli(setup(), [url()]);
    const run = await cli(setup(), ['resume', appId], '7\n1\n');
    expect(run.code).toBe(0);
    expect(run.stderr).toContain('Notice period\n  1. Two weeks\n  2. One month\nNumber: ');
    expect(run.stderr).toContain('must be one of the listed options');
    expect((await profile()).answers).toEqual({ 'notice period': 'Two weeks' });
  });

  it('repeats the questions without a terminal or an answers file, opening no browser', async () => {
    await cli(setup(), [url()]);
    const deps = setup();
    const run = await cli(deps, ['resume', appId]);
    expect(run.code).toBe(10);
    expect(run.result).toMatchObject({ appId, step: 'questions', pendingQuestions: [question] });
    expect(run.stderr).toContain('--answers');
    expect(deps.launch).not.toHaveBeenCalled();
  });

  it('asks again for a pending question the profile already answers, and takes the same file again', async () => {
    await cli(setup(), [url()]);
    const busy = setup();
    busy.acquireLock.mockRejectedValue(new ApplicationLockBusy());
    const file = await answersFile({ 'notice period': 'Two weeks' });
    const stopped = await cli(busy, ['resume', appId, '--answers', file]);
    expect(stopped.result).toMatchObject({ status: 'error', step: 'lock' });
    expect(await state()).toMatchObject({ pendingQuestions: [question] });

    // The saved answer may be one the driver could not use, so the question stays answerable.
    const asked = await cli(setup(), ['resume', appId]);
    expect(asked.code).toBe(10);
    expect(asked.result).toMatchObject({ pendingQuestions: [question] });
    expect((await cli(busy, ['resume', appId, '--answers', file])).result).toMatchObject({ step: 'lock' });
    const again = await cli(setup(), ['resume', appId, '--answers', await answersFile({ 'notice period': 'One month' })]);
    expect(again.code).toBe(0);
    expect(again.result).toMatchObject({ status: 'review' });
    expect((await profile()).answers).toEqual({ 'notice period': 'One month' });
  });

  it('lists options verbatim even when one equals a saved answer', async () => {
    await cli(setup(), [url()]);
    const busy = setup();
    busy.acquireLock.mockRejectedValue(new ApplicationLockBusy());
    await cli(busy, ['resume', appId, '--answers', await answersFile({ 'notice period': 'Two weeks' })]);
    const asked = await cli(setup(), ['resume', appId]);
    expect(asked.result).toMatchObject({ pendingQuestions: [{ options: noticeOptions }] });
  });

  it('saves nothing and reports the application when a pending question has no usable key', async () => {
    await cli(setup(), [url()]);
    const stored = await state();
    const keyless = { ...question, key: '?' };
    await writeFile(appFile('state.json'), JSON.stringify({ ...stored, pendingQuestions: [keyless] }), { mode: 0o600 });
    const deps = setup();
    const run = await cli(deps, ['resume', appId, '--answers', await answersFile({ '?': 'Two weeks' })]);
    expect(run.result).toMatchObject({ appId, status: 'error', step: 'resume' });
    expect(run.stderr).toBe('A pending question has no key\n');
    expect((await profile()).answers).toEqual({});
    expect(deps.launch).not.toHaveBeenCalled();
  });

  it('reports an invalid answer as an outcome of the application', async () => {
    await cli(setup(), [url()]);
    const run = await cli(setup(), ['resume', appId, '--answers', await answersFile({ 'notice period': 'a year' })]);
    expect(run.result).toMatchObject({ appId, status: 'error', step: 'resume' });
    expect(run.stderr).toBe('Answer for "notice period" must be one of the listed options\n');
  });

  it('stores one question per normalized key, required if any field is, hiding contact details in options', async () => {
    const base = fakeDriver('needs-input');
    const options = ['Two weeks', 'Mail zeb@quill.example', 'Call +1 212 555-0199'];
    const noisy: AtsDriver = {
      ...base,
      async *steps() {
        yield {
          kind: 'needs-input', step: 'questions',
          questions: [
            { key: 'Notice Period!', label: 'Notice period', type: 'select', options, required: false },
            { key: 'notice period', label: 'Notice', type: 'text', required: true },
          ],
        };
      },
    };
    const run = await cli(setup(noisy), [url()]);
    expect(run.result['pendingQuestions']).toEqual([{ ...question, options: ['Two weeks', 'Mail [REDACTED]', 'Call [REDACTED]'], required: true }]);
    expect((await state())['pendingQuestions']).toEqual([{ ...question, options, required: true }]);
  });

  it('saves nothing when the answers file is invalid', async () => {
    await cli(setup(), [url()]);
    const deps = setup();
    const run = await cli(deps, ['resume', appId, '--answers', await answersFile({ 'notice period': 'a year' })]);
    expect(run.code).toBe(1);
    expect((await profile()).answers).toEqual({});
    expect(deps.launch).not.toHaveBeenCalled();
  });

  it('restarts at the step a killed run was in', async () => {
    await cli(setup(fakeDriver('review')), [url()]);
    // As a kill after `contact` leaves it: no result, and a session nothing ended.
    const stored = await state();
    await writeFile(appFile('state.json'), JSON.stringify({
      ...stored, currentStep: 'after:contact', completedSteps: ['contact'], lastResult: null,
      fields: (stored['fields'] as { step: string }[]).filter((field) => field.step === 'contact'),
      session: { id: '00000000-0000-4000-8000-000000000000', pid: 1, startedAt: stored['createdAt'], reviewReachedAt: null },
    }), { mode: 0o600 });
    const resumes: RunContext['resume'][] = [];
    const driver = fakeDriver('review');
    const run = await cli(setup({ ...driver, steps: (context) => { resumes.push(context.resume); return driver.steps(context); } }),
      ['resume', appId]);
    expect(run.code).toBe(0);
    expect(resumes).toEqual([{ step: 'after:contact', completedSteps: ['contact'] }]);
    expect(await state()).toMatchObject({ completedSteps: ['contact', 'details'], session: { pid: process.pid } });
    const log = await readFile(appFile('steps.log'), 'utf8');
    expect(log.match(/"step":"contact","status":"done"/g)).toHaveLength(1);
  });

  it('refuses to resume a missing, finished or changed application before the browser opens', async () => {
    const deps = setup();
    const missing = await cli(deps, ['resume', appId]);
    expect([missing.code, missing.stderr]).toEqual([1, 'No stored application has that ID\n']);

    await cli(setup(), [url()]);
    await writeFile(path.join(home, 'resume.pdf'), '%PDF-1.4 other', { mode: 0o600 });
    const changed = await cli(deps, ['resume', appId], '1\n');
    expect([changed.code, changed.stderr]).toEqual([1, 'Application profile changed\n']);
    // An outcome of this application, not a CLI usage error.
    expect(changed.result).toMatchObject({ appId, status: 'error', step: 'resume' });

    await new ApplicationStore(await ensureHome(home)).update(appId, { finished: true });
    await writeFile(path.join(home, 'resume.pdf'), '%PDF-1.4 fake', { mode: 0o600 });
    expect((await cli(deps, ['resume', appId])).stderr).toBe('Application is finished\n');
    expect(deps.launch).not.toHaveBeenCalled();
  });

  it('rejects --answers when nothing is pending, and an engine resume with nothing stored', async () => {
    await cli(setup(fakeDriver('review')), [url()]);
    const run = await cli(setup(), ['resume', appId, '--answers', await answersFile({})]);
    expect(run.stderr).toContain('No questions are pending');

    const { run: engine } = await import('../../src/engine/run.ts');
    const loaded = await (await import('../../src/profile/index.ts')).loadProfile(profilePath());
    const outcome = await engine(url(), { until: 'review', mode: 'dry-run', headless: true, profile: loaded, resume: true },
      setup(fakeDriver('review'), '9'));
    expect(outcome).toMatchObject({ kind: 'error', message: 'No stored application to resume' });
  });

  it('shows status without values', async () => {
    await cli(setup(), [url()]);
    const list = await cli({}, ['status']);
    expect(list.code).toBe(0);
    expect(list.result).toMatchObject({ applications: [{ appId, currentStep: 'questions' }] });
    const one = await cli({}, ['status', appId]);
    expect(one.result).toMatchObject({
      application: { completedSteps: ['contact'], fields: [{ key: 'fullName', status: 'filled' }] },
    });
    expect(one.stderr).toContain('contact / Full name: filled');
    for (const secret of secrets) expect(list.stdout + list.stderr + one.stdout + one.stderr).not.toContain(secret);
  });
});
