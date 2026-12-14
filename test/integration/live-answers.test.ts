/* eslint-disable @typescript-eslint/no-explicit-any -- JSON files are asserted on loosely */
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { launchBrowser } from '../../src/browser/launcher.ts';
import { createAnswersCommand } from '../../src/cli/commands/answers.ts';
import { commandRegistry } from '../../src/cli/commands/index.ts';
import { createRunCommand } from '../../src/cli/commands/run.ts';
import { main } from '../../src/cli/main.ts';
import { aiRecords } from '../../src/draft/provenance.ts';
import type { EngineDeps } from '../../src/engine/run.ts';
import { ensureHome, type HomePaths } from '../../src/home/layout.ts';
import type { Profile } from '../../src/profile/index.ts';
import { profilesRoot, readRoleFiles, splitProfile, writeNewLayer } from '../../src/profile/roles.ts';
import { roleSource } from '../../src/profile/source.ts';
import { applicationId, ApplicationStore } from '../../src/state/index.ts';
import type { StructuredInput } from '../../src/llm/provider.ts';
import type { AtsDriver, AtsTarget, PendingQuestion } from '../../src/types.ts';
import { submittingDriver } from '../fixtures/fake-driver/driver.ts';
import { useFixtureServer } from '../support/use-fixture-server.ts';
import { fakeModel, typed } from '../unit/ai/fixture.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';

// Live AI answers end to end (R56), with a fake model and the fixture ATS: an unknown question is answered once, filled,
// saved to the selected role and reused with no model call; never-draft questions are still asked; and a real submit
// (to the fixture server only) waits until the AI answer is reviewed. No live model call.

const server = useFixtureServer();
const NOTICE: PendingQuestion = { key: 'notice period', label: 'Notice period', type: 'select', options: ['Two weeks', 'One month'], required: true };
const GENDER: PendingQuestion = { key: 'what is your gender', label: 'What is your gender?', type: 'select', options: ['Female', 'Male', 'Decline'], required: true };
const GROUNDED = typed('One month', 'profile', 'Can start after one month notice');

let home: HomePaths;
beforeEach(async () => {
  // Short: the review window's socket path may not pass about 100 bytes.
  home = await ensureHome(await mkdtemp(path.join(tmpdir(), 'ja-l-')));
  vi.stubEnv('JOB_APPLIER_HOME', home.root);
  const { base, role } = splitProfile(syntheticProfile({
    person: { firstName: 'Zebulon', lastName: 'Quillfeather' }, contact: { email: 'zeb@quill.test', phone: '+1 212 555-0199' },
    description: 'Can start after one month notice; prefers hybrid work.',
  }));
  await writeNewLayer(path.join(profilesRoot(home.root), 'base'), base, {});
  await writeNewLayer(path.join(profilesRoot(home.root), 'lead'), { ...role, title: 'Engineering Lead' }, {});
  await writeNewLayer(path.join(profilesRoot(home.root), 'ic'), { title: 'IC' }, {});
  await writeFile(path.join(profilesRoot(home.root), 'base', 'resume.pdf'), '%PDF-1.4 fake', { mode: 0o600 });
  server().route('POST', '/submit-click', (_req, res) => { res.writeHead(204).end(); });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

/**
 * A driver that asks `questions` it has no saved answer for, else fills the form's summary with the answer and reports
 * that field (labelled "Summary", so the highlight finds it), then stops at review. It can submit like the fixture ATS.
 */
function askingDriver(questions: PendingQuestion[], filled: string[] = [], oneAtATime = false): AtsDriver {
  const submitting = submittingDriver('done');
  return {
    ...submitting,
    steps: async function* ({ page, profile }) {
      const { person, answers } = profile as Profile;
      await page.locator('#fullName').fill(person.firstName);
      yield { kind: 'filled', step: 'contact', fields: [{ key: 'fullName', step: 'contact', label: 'Full name', status: 'filled' }] };
      const missing = questions.filter(({ key }) => answers[key] === undefined);
      if (missing.length) {
        yield { kind: 'needs-input', step: 'questions', questions: oneAtATime ? missing.slice(0, 1) : missing };
        return;
      }
      const value = String(answers[NOTICE.key]);
      if (await page.locator('#summary').count()) await page.locator('#summary').fill(value);
      filled.push(value);
      // The same answer in a second, unlabelled field: flagged, but nothing to outline.
      yield {
        kind: 'filled', step: 'questions',
        fields: [{ key: NOTICE.key, step: 'questions', label: 'Summary', status: 'filled' }, { key: 'notice-period', step: 'questions', status: 'filled' }],
      };
      yield { kind: 'review', step: 'review' };
    },
  };
}

function engine(driver: AtsDriver, page: string, jobId: string, extra: Partial<EngineDeps> = {}): Partial<EngineDeps> {
  const target: AtsTarget = { ats: 'greenhouse', boardToken: 'acme', jobId, applyUrl: `${server().origin}${page}` };
  return {
    resolve: async () => target,
    getJobHints: async () => ({ open: 'unknown', expectedQuestions: [] }),
    detect: async (found) => ({ kind: 'detected', ats: 'greenhouse', via: 'page', frame: found.mainFrame() }),
    loadDriver: async () => driver,
    acquireLock: async () => async () => undefined,
    launch: async (options) => launchBrowser({ ...options, headless: true }),
    ...extra,
  };
}

function cli(argv: string[], registry: Partial<typeof commandRegistry>, input = new PassThrough()) {
  const out = { write: vi.fn<(text: string) => void>() };
  const err = { write: vi.fn<(text: string) => void>() };
  const running = main([...argv, '--json'], out, err, {
    source: async () => roleSource(home.root, 'lead'),
    registry: { ...commandRegistry, ...registry },
    io: { input, isTTY: false },
  });
  return { running, out, stderr: () => err.write.mock.calls.map(([text]) => text).join(''), result: () => JSON.parse(out.write.mock.calls[0]![0]) as Record<string, any> };
}

describe('[R56] live answers against the fixture ATS (dry run)', () => {
  it('answers an unknown question once, fills and saves it to the role, then reuses it with zero model calls', async () => {
    const model = fakeModel(GROUNDED);
    const filled: string[] = [];
    const apply = (jobId: string) => cli([`${server().origin}/generic/form.html`, '--ai', '--headless'], {
      apply: createRunCommand('review', engine(askingDriver([NOTICE], filled), '/generic/form.html', jobId), {}, { provider: () => model }),
    });

    const first = apply('1');
    expect(await first.running).toBe(0);
    expect(first.result()).toMatchObject({ status: 'review', step: 'review', mode: 'dry-run' });
    expect(model.calls).toHaveLength(1);
    expect(model.calls[0]!.effort).toBe('medium');
    // The page's text went along as untrusted job context.
    expect(model.calls[0]!.prompt).toContain('"jobDescription"');
    expect(filled).toEqual(['One month']);
    // Saved to the selected role only, with provenance, unreviewed.
    expect((await readRoleFiles(home.root, 'lead')).roleAnswers).toEqual({ 'notice period': 'One month' });
    expect((await readRoleFiles(home.root, 'ic')).roleAnswers).toEqual({});
    expect((await aiRecords(home, 'role:lead'))['notice period']).toMatchObject({ source: 'ai', via: 'live', reviewed: false });
    // Highlighted in the report and the state.
    expect(first.stderr()).toContain('Summary: filled (AI answer, not reviewed yet)');
    expect(first.stderr()).toContain('outlined in the screenshots');
    const appId = applicationId({ ats: 'greenhouse', jobId: '1' });
    const state = (await new ApplicationStore(home).load(appId))!;
    expect(state.aiAnswers).toEqual([{ key: 'notice period', scope: 'role:lead', recordKey: 'notice period' }]);
    expect(state.fields.find(({ key }) => key === 'notice period')).toMatchObject({ ai: true });
    expect((await readdir(new ApplicationStore(home).paths(appId).screenshots)).length).toBeGreaterThan(0);

    // A second application: the bank answers it, no model call.
    const second = apply('2');
    expect(await second.running).toBe(0);
    expect(second.result().status).toBe('review');
    expect(model.calls).toHaveLength(1);
    expect(filled).toEqual(['One month', 'One month']);
    // Still flagged: the candidate has not reviewed it.
    expect(second.stderr()).toContain('(AI answer, not reviewed yet)');
  });

  it('never sends a never-draft question: it is asked, and the run stops at needs-input', async () => {
    const model = fakeModel(typed('Decline', 'profile', 'x'));
    const run = cli([`${server().origin}/generic/form.html`, '--ai', '--headless'], {
      apply: createRunCommand('review', engine(askingDriver([NOTICE, GENDER]), '/generic/form.html', '3'), {}, { provider: () => fakeModel([GROUNDED, typed('Decline', 'profile', 'x')]) }),
    });
    expect(await run.running).toBe(10);
    expect(run.result()).toMatchObject({ status: 'needs-input', pendingQuestions: [{ key: 'what is your gender' }] });
    expect(model.calls).toHaveLength(0);
    expect((await readRoleFiles(home.root, 'lead')).roleAnswers).toEqual({ 'notice period': 'One month' });
  });

  it('answers questions that appear one after another, up to two rounds a run; the rest is asked', async () => {
    const STACK: PendingQuestion = { key: 'preferred work', label: 'Preferred work arrangement', type: 'select', options: ['Remote', 'Hybrid'], required: true };
    const START: PendingQuestion = { key: 'start', label: 'Earliest start', type: 'text', required: true };
    const model = fakeModel((input: StructuredInput<unknown>) => input.prompt.includes('Notice period') ? GROUNDED : typed('Hybrid', 'profile', 'prefers hybrid work'));
    const run = cli([`${server().origin}/generic/form.html`, '--ai', '--headless'], {
      apply: createRunCommand('review', engine(askingDriver([NOTICE, STACK, START], [], true), '/generic/form.html', '5'), {}, { provider: () => model }),
    });
    expect(await run.running).toBe(10);
    expect(run.result()).toMatchObject({ status: 'needs-input', pendingQuestions: [{ key: 'start' }] });
    expect(model.calls).toHaveLength(2);
    const state = (await new ApplicationStore(home).load(applicationId({ ats: 'greenhouse', jobId: '5' })))!;
    expect(state.aiAnswers?.map(({ key }) => key)).toEqual(['notice period', 'preferred work']);
  });

  it('asks as before when the model cannot ground an answer', async () => {
    const model = fakeModel(typed('Two weeks', 'profile', 'a quote that is not in the profile'));
    const run = cli([`${server().origin}/generic/form.html`, '--ai', '--headless'], {
      apply: createRunCommand('review', engine(askingDriver([NOTICE]), '/generic/form.html', '4'), {}, { provider: () => model }),
    });
    expect(await run.running).toBe(10);
    expect(model.calls).toHaveLength(1);
    expect((await readRoleFiles(home.root, 'lead')).roleAnswers).toEqual({});
  });
});

describe('[R56] a real submit waits for the AI answers to be reviewed', () => {
  it('refuses `apply submit` while the live answer is unreviewed, and submits once it is accepted', async () => {
    const model = fakeModel(GROUNDED);
    let browser: Awaited<ReturnType<typeof launchBrowser>> | undefined;
    const deps = engine(askingDriver([NOTICE]), '/generic/submit.html', '1', {
      launch: async (options) => (browser = await launchBrowser({ ...options, headless: true })),
      now: () => new Date('2026-12-09T11:59:00.000Z'),
      emailClient: async () => { throw new Error('no mail in this test'); },
    });
    // Headed (the browser itself is headless): the run holds the review window open for a submit.
    const held = cli([`${server().origin}/generic/submit.html`, '--ai', '--live'], { apply: createRunCommand('review', deps, {}, { provider: () => model }) });
    await vi.waitFor(() => expect(held.out.write).toHaveBeenCalled(), { timeout: 30_000 });
    expect(held.result()).toMatchObject({ status: 'review', mode: 'live' });
    const clicks = () => server().requests.filter((request) => request.path === '/submit-click').length;

    const appId = applicationId({ ats: 'greenhouse', jobId: '1' });
    const submit = async () => {
      const run = cli(['submit', appId, '--live', '--company', 'acme', '--job-id', '1'], {});
      await run.running;
      return { result: run.result(), stderr: run.stderr() };
    };
    const refused = await submit();
    expect(refused.result).toMatchObject({ status: 'blocked', step: 'submit' });
    expect(refused.stderr).toContain('1 AI answer(s) in this application are not reviewed yet');
    expect(refused.stderr).toContain('Notice period');
    expect(clicks()).toBe(0);

    const review = cli(['answers', 'review', '--accept', 'all'], { answers: createAnswersCommand({ home: async () => home }) });
    expect(await review.running).toBe(0);
    expect(review.stderr()).toContain('Accepted 1 AI answer(s).');

    const sent = await submit();
    expect(sent.result).toMatchObject({ status: 'review', step: 'submitted' });
    expect(clicks()).toBe(1);
    await browser!.context.pages()[0]!.close();
    await held.running;
    expect(JSON.parse(await readFile(path.join(home.root, 'audit.log'), 'utf8').then((text) => text.trim().split('\n').at(-1)!))).toMatchObject({ outcome: 'submitted' });
  });
});
