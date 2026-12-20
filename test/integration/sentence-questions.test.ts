/* eslint-disable @typescript-eslint/no-explicit-any -- JSON results are asserted on loosely */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { launchBrowser } from '../../src/browser/launcher.ts';
import { commandRegistry } from '../../src/cli/commands/index.ts';
import { createResumeCommand } from '../../src/cli/commands/resume.ts';
import { createRunCommand } from '../../src/cli/commands/run.ts';
import { main } from '../../src/cli/main.ts';
import { detect } from '../../src/detect/index.ts';
import { loadDriver } from '../../src/drivers/registry.ts';
import type { EngineDeps } from '../../src/engine/run.ts';
import { ensureHome, type HomePaths } from '../../src/home/layout.ts';
import type { LlmProvider } from '../../src/llm/provider.ts';
import { normalizeQuestionKey } from '../../src/profile/normalize.ts';
import type { Profile } from '../../src/profile/index.ts';
import { profilesRoot, readRoleFiles, splitProfile, writeNewLayer } from '../../src/profile/roles.ts';
import { roleSource } from '../../src/profile/source.ts';
import { applicationId, ApplicationStore } from '../../src/state/index.ts';
import type { AtsDriver, AtsName, AtsTarget, FieldStatus } from '../../src/types.ts';
import { submittingDriver } from '../fixtures/fake-driver/driver.ts';
import { useFixtureServer } from '../support/use-fixture-server.ts';
import { fakeModel, typed } from '../unit/ai/fixture.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';

// SRI-128: sentence-style custom questions fill from the profile on every driver, a required question nothing answers
// is never skipped on the way to review (it is asked, or answered live when AI answers are on), and optional
// leftovers are listed in the run's report. Dummy data and fixture pages only; nothing is submitted.

const server = useFixtureServer();
const COMMUTE = 'This role requires being in the office 3-4 days a week. Are you able to commute to this location?';
const GH_COMMUTE = 'Are you able to commute to our office 3 days a week?';
const ON_SITE = typed('Yes', 'profile', 'Happy to work from the office three days a week');

let home: HomePaths;
beforeEach(async () => {
  // Short: the review window's socket path may not pass about 100 bytes.
  home = await ensureHome(await mkdtemp(path.join(tmpdir(), 'ja-s-')));
  vi.stubEnv('JOB_APPLIER_HOME', home.root);
  const { base, role } = splitProfile(syntheticProfile({
    person: { firstName: 'Zebulon', lastName: 'Quillfeather' },
    contact: { email: 'zeb@quill.test', phone: '+1 212 555-0199' },
    links: { linkedin: 'https://quill.test/in/zebulon' },
    location: 'Shelbyville, Exampleland',
    description: 'Happy to work from the office three days a week.',
  }));
  await writeNewLayer(path.join(profilesRoot(home.root), 'base'), base, {});
  await writeNewLayer(path.join(profilesRoot(home.root), 'lead'), { ...role, title: 'Engineering Lead' }, {});
  await writeFile(path.join(profilesRoot(home.root), 'base', 'resume.pdf'), '%PDF-1.4 fake', { mode: 0o600 });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const target = (ats: AtsName, page: string): AtsTarget =>
  ({ ats, boardToken: 'fixtureco', jobId: page.replace(/\W+/g, '-'), applyUrl: `${server().origin}${page}` });

function engine(ats: 'ashby' | 'greenhouse', page: string, driver?: AtsDriver): Partial<EngineDeps> {
  return {
    resolve: async () => target(ats, page),
    getJobHints: async () => ({ open: 'unknown', expectedQuestions: [] }),
    detect: driver ? async (found) => ({ kind: 'detected', ats, via: 'page', frame: found.mainFrame() }) : detect,
    loadDriver: driver ? async () => driver : loadDriver,
    acquireLock: async () => async () => undefined,
    launch: async (options) => launchBrowser({ ...options, headless: true }),
  };
}

async function cli(deps: Partial<EngineDeps>, argv: string[], provider?: LlmProvider) {
  const out = { write: vi.fn<(text: string) => void>() };
  const err = { write: vi.fn<(text: string) => void>() };
  const input = new PassThrough();
  input.end();
  const live = provider ? { provider: () => provider } : {};
  const code = await main([...argv, '--json', '--headless'], out, err, {
    source: async () => roleSource(home.root, 'lead'),
    registry: { ...commandRegistry, apply: createRunCommand('review', deps, {}, live), resume: createResumeCommand(deps, {}, live) },
    io: { input, isTTY: false },
  });
  return {
    code, stderr: err.write.mock.calls.map(([text]) => text).join(''),
    result: JSON.parse(out.write.mock.calls.map(([text]) => text).join('')) as Record<string, any>,
  };
}

const stored = async (ats: AtsName, page: string) =>
  (await new ApplicationStore(home).load(applicationId(target(ats, page))))!;
const statuses = (fields: FieldStatus[]) => Object.fromEntries(fields.map(({ key, status }) => [key, status]));

async function answer(id: string, deps: Partial<EngineDeps>, answers: Record<string, unknown>) {
  const file = path.join(home.root, 'answers.json');
  await writeFile(file, JSON.stringify(answers), { mode: 0o600 });
  return cli(deps, ['resume', id, '--answers', file]);
}

describe('Ashby: sentence-style questions (the SRI-128 posting)', () => {
  const page = '/ashby/application-sentence.html';

  it('fills them from the profile, asks the one nothing answers, and reports the optional one left empty', async () => {
    const deps = engine('ashby', page);
    const first = await cli(deps, [`${server().origin}${page}`]);
    // The required titles carry a CSS-module class: they are still read as required, so the run asks.
    expect(first.code).toBe(10);
    expect(first.result).toMatchObject({
      status: 'needs-input', step: 'application',
      pendingQuestions: [{ key: normalizeQuestionKey(COMMUTE), label: COMMUTE, type: 'radio', options: ['Yes', 'No'], required: true }],
      fillSummary: { pending: 1 },
    });
    // The profile answers everything else: phone, LinkedIn, authorization and sponsorship are not asked.
    expect(first.result['pendingQuestions']).toHaveLength(1);

    const resumed = await answer(first.result['appId'], deps, { [COMMUTE]: 'Yes' });
    expect({ code: resumed.code, stderr: resumed.stderr }).toEqual({ code: 0, stderr: expect.any(String) });
    expect(statuses((await stored('ashby', page)).fields)).toEqual({
      name: 'filled', email: 'filled', resume: 'filled', 'where are you currently located': 'filled',
      'please provide your phone number': 'filled',
      'please provide your linkedin profile': 'filled',
      'are you legally authorized to work in the us': 'filled',
      'will you now or in the future require visa sponsorship to work in the united states': 'filled',
      [normalizeQuestionKey(COMMUTE)]: 'filled',
      'what is your github optional': 'skipped',
    });
    expect(resumed.result).toMatchObject({
      status: 'review',
      fillSummary: { filled: 9, aiAnswered: 0, pending: 0, leftEmpty: 1, leftEmptyLabels: ['What is your GitHub? (optional)'] },
    });
    expect(resumed.stderr).toContain('Ready for review: filled 9, AI-answered 0, pending 0, left empty (optional) 1.');
    expect(resumed.stderr).toContain('Left empty (optional): What is your GitHub? (optional)');
    // The report carries labels, never values.
    for (const secret of ['555-0199', 'quill.test', 'Zebulon']) expect(resumed.stderr + JSON.stringify(resumed.result)).not.toContain(secret);
  }, 180_000);

  it('answers the uncovered required question live when AI answers are on, and counts it as AI-answered', async () => {
    const model = fakeModel(ON_SITE);
    const run = await cli(engine('ashby', page), [`${server().origin}${page}`, '--ai'], model);
    expect({ code: run.code, stderr: run.stderr }).toEqual({ code: 0, stderr: expect.any(String) });
    expect(model.calls).toHaveLength(1);
    expect(run.result).toMatchObject({ status: 'review', fillSummary: { filled: 8, aiAnswered: 1, pending: 0, leftEmpty: 1 } });
    expect((await readRoleFiles(home.root, 'lead')).roleAnswers).toEqual({ [normalizeQuestionKey(COMMUTE)]: 'Yes' });
  }, 180_000);
});

describe('Greenhouse: sentence-style custom questions', () => {
  const page = '/greenhouse/sentence.html';

  it('fills them from the profile, asks the one nothing answers, and reports the optional one left empty', async () => {
    const deps = engine('greenhouse', page);
    const first = await cli(deps, [`${server().origin}${page}`]);
    expect(first.code).toBe(10);
    expect(first.result).toMatchObject({
      status: 'needs-input',
      pendingQuestions: [{ key: normalizeQuestionKey(GH_COMMUTE), label: GH_COMMUTE, type: 'select', options: ['Yes', 'No'], required: true }],
    });

    const resumed = await answer(first.result['appId'], deps, { [GH_COMMUTE]: 'No' });
    expect(resumed.code).toBe(0);
    expect(resumed.result).toMatchObject({ status: 'review', fillSummary: { pending: 0, aiAnswered: 0 } });
    expect(resumed.result['fillSummary'].leftEmptyLabels).toContain('What is your GitHub? (optional)');
    const fields = statuses((await stored('greenhouse', page)).fields);
    expect(fields).toMatchObject({
      'please provide your linkedin profile': 'filled',
      'are you legally authorized to work in the us': 'filled',
      'will you now or in the future require visa sponsorship to work in the us': 'filled',
      [normalizeQuestionKey(GH_COMMUTE)]: 'filled',
      'what is your github optional': 'skipped',
    });
  }, 180_000);
});

/**
 * A driver that, like the live run, leaves a required question `skipped` and goes on to review unless the profile
 * holds an answer for it; an optional one it cannot answer is skipped too.
 */
function skippingDriver(): AtsDriver {
  return {
    ...submittingDriver('done'),
    steps: async function* ({ profile }) {
      const { answers } = profile as Profile;
      const commute = answers[normalizeQuestionKey(COMMUTE)] === undefined ? 'skipped' : 'filled';
      yield {
        kind: 'filled', step: 'questions', fields: [
          { key: 'q1', step: 'questions', label: COMMUTE, status: commute, required: true, ...(commute === 'skipped' && { reason: 'no answer' }) },
          // Required, but the driver had an answer the control would not take: shown at review, not asked again.
          { key: 'q0', step: 'questions', label: 'Preferred office', status: 'skipped', required: true, reason: 'no matching option' },
          { key: 'q2', step: 'questions', label: 'Anything else?', status: 'skipped', required: false },
          { key: 'q3', step: 'questions', label: 'Cover letter', status: 'skipped' },
          { key: 'unlabelled', step: 'questions', status: 'skipped' },
        ],
      };
      yield { kind: 'review', step: 'review' };
    },
  };
}

describe('engine: a required field left empty never reaches review', () => {
  const page = '/generic/form.html';

  it('stops for it as a pending question (exit 10), keyed by its label, then reaches review once answered', async () => {
    const deps = engine('greenhouse', page, skippingDriver());
    const first = await cli(deps, [`${server().origin}${page}`]);
    expect(first.code).toBe(10);
    expect(first.result).toMatchObject({
      status: 'needs-input', step: 'questions',
      pendingQuestions: [{ key: normalizeQuestionKey(COMMUTE), label: COMMUTE, type: 'text', required: true }],
      fillSummary: { filled: 0, aiAnswered: 0, pending: 1, leftEmpty: 3, leftEmptyLabels: ['Anything else?', 'Cover letter', 'unlabelled'] },
    });
    expect((await stored('greenhouse', page)).lastResult).toEqual({ status: 'needs-input', step: 'questions' });
    const log = await readFile(path.join(new ApplicationStore(home).paths(first.result['appId']).directory, 'steps.log'), 'utf8');
    expect(log).toContain('1 required field(s) left empty');
    expect(log).toContain('pending 1, left empty (optional) 3');

    const resumed = await answer(first.result['appId'], deps, { [COMMUTE]: 'yes' });
    expect(resumed.code).toBe(0);
    expect(resumed.result).toMatchObject({ status: 'review', fillSummary: { filled: 1, pending: 0, leftEmpty: 3 } });
  }, 180_000);

  it('has it answered live when AI answers are on', async () => {
    const model = fakeModel(ON_SITE);
    const run = await cli(engine('greenhouse', page, skippingDriver()), [`${server().origin}${page}`, '--ai'], model);
    expect(run.code).toBe(0);
    expect(model.calls).toHaveLength(1);
    expect(run.result).toMatchObject({ status: 'review', fillSummary: { filled: 0, aiAnswered: 1, pending: 0, leftEmpty: 3 } });
  }, 180_000);
});
