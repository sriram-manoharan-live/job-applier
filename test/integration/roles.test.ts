/**
 * Role profiles end to end (R55): the mock Greenhouse form run through the real CLI, engine, driver and Chromium,
 * once per role. Each run must use its own role's profile, résumé and answers. The profile is a dummy, so every run is
 * dry-run; nothing is ever submitted.
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { launchBrowser } from '../../src/browser/launcher.ts';
import { commandRegistry } from '../../src/cli/commands/index.ts';
import { createResumeCommand } from '../../src/cli/commands/resume.ts';
import { createRunCommand } from '../../src/cli/commands/run.ts';
import { main } from '../../src/cli/main.ts';
import { detect } from '../../src/detect/index.ts';
import { loadDriver } from '../../src/drivers/registry.ts';
import type { EngineDeps } from '../../src/engine/run.ts';
import { ensureHome } from '../../src/home/layout.ts';
import { applicationProfileFingerprint, loadRole, profilesRoot, setDefaultRole, splitProfile } from '../../src/profile/index.ts';
import { writeNewLayer } from '../../src/profile/roles.ts';
import { applicationId } from '../../src/state/index.ts';
import { Tracker } from '../../src/tracker/index.ts';
import type { AtsTarget } from '../../src/types.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';

const extra = () => `${inject('fixtureOrigin')}/greenhouse/extra.html`;
const target = (jobId: string): AtsTarget => ({ ats: 'greenhouse', boardToken: 'acme', jobId, applyUrl: extra() });

let home: string;
const layer = (name: string, file = 'profile.json') => path.join(profilesRoot(home), name, file);
const json = async (file: string) => JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
const state = async (jobId: string) =>
  json(path.join(home, 'applications', applicationId(target(jobId)), 'state.json'));

beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'ja-roles-int-'));
  vi.stubEnv('JOB_APPLIER_HOME', home);
  await ensureHome(home);
  const { base } = splitProfile(syntheticProfile({ dummy: true, person: { firstName: 'Zebulon', lastName: 'Quillfeather' } }));
  await writeNewLayer(path.join(profilesRoot(home), 'base'), base, {});
  // Each role its own location, résumé and answer to the same question.
  await writeNewLayer(path.join(profilesRoot(home), 'lead'), {
    title: 'Engineering Lead', location: 'Springfield, Exampleland', resume: 'lead.pdf',
  }, { 'why do you want to work here': 'To lead the platform team.' });
  await writeNewLayer(path.join(profilesRoot(home), 'ic'), {
    title: 'Individual Contributor', location: 'Shelbyville, Exampleland', resume: 'ic.pdf',
  }, { 'why do you want to work here': 'To build the platform.' });
  await writeFile(layer('lead', 'lead.pdf'), '%PDF-1.4 lead', { mode: 0o600 });
  await writeFile(layer('ic', 'ic.pdf'), '%PDF-1.4 ic', { mode: 0o600 });
  await setDefaultRole(home, 'lead');
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

function engine(jobId: string): Partial<EngineDeps> {
  return {
    resolve: vi.fn<EngineDeps['resolve']>(async () => target(jobId)),
    getJobHints: vi.fn<EngineDeps['getJobHints']>(async () => ({ open: 'unknown', expectedQuestions: [] })),
    detect,
    loadDriver: vi.fn<EngineDeps['loadDriver']>((ats) => loadDriver(ats)),
    acquireLock: vi.fn<EngineDeps['acquireLock']>(async () => async () => undefined),
    launch: vi.fn<EngineDeps['launch']>(launchBrowser),
  };
}

/** The real CLI, with no --profile: the role comes from --role, the application, or the default. */
async function cli(jobId: string, args: string[]) {
  const out = { write: vi.fn<(text: string) => void>() };
  const err = { write: vi.fn<(text: string) => void>() };
  const input = new PassThrough();
  input.end();
  const deps = engine(jobId);
  const registry = { ...commandRegistry, apply: createRunCommand('review', deps), resume: createResumeCommand(deps) };
  const code = await main([...args, '--json', '--headless', '--live'], out, err, { registry, io: { input, isTTY: false } });
  const stdout = out.write.mock.calls.map(([text]) => text).join('');
  return { code, result: JSON.parse(stdout) as Record<string, unknown>, stderr: err.write.mock.calls.map(([text]) => text).join('') };
}

const statusOf = async (jobId: string, key: string) =>
  ((await state(jobId))['fields'] as { key: string; status: string }[]).find((field) => field.key === key)?.status;

describe('role profiles through the engine [R55]', () => {
  it('runs the mock ATS with two roles, each with its own profile, résumé and answers, and reuses each role\'s answers', async () => {
    // Role `lead`: stops for the two questions no profile answers.
    const lead = await cli('1', [extra(), '--role', 'lead']);
    expect(lead.code).toBe(10);
    // A dummy part keeps the whole run dry, even with --live.
    expect(lead.result).toMatchObject({ status: 'needs-input', mode: 'dry-run' });
    expect(await state('1')).toMatchObject({ role: 'lead', mode: 'dry-run' });
    // Filled from the lead profile and résumé: the fingerprint covers both.
    expect((await state('1'))['profileFingerprint']).toBe(await applicationProfileFingerprint(await loadRole(home, 'lead')));
    expect(await statusOf('1', 'location')).toBe('filled');

    // Answered on resume (which takes the application's role by itself): saved to the lead role only.
    const answers = path.join(home, 'answers.json');
    await writeFile(answers, JSON.stringify({ 'How did you hear about us?': 'referral', 'Preferred work arrangement': 'hybrid' }), { mode: 0o600 });
    const resumed = await cli('1', ['resume', String(lead.result['appId']), '--answers', answers]);
    expect(resumed.code).toBe(0);
    expect(await json(layer('lead', 'answers.json'))).toMatchObject({ 'how did you hear about us': 'Referral', 'preferred work arrangement': 'Hybrid' });
    expect(await json(layer('ic', 'answers.json'))).toEqual({ 'why do you want to work here': 'To build the platform.' });
    expect(await json(layer('base', 'answers.json'))).toEqual({});

    // Role `ic` on another job: its own profile and résumé, and the lead's answers are not there to use.
    const ic = await cli('2', [extra(), '--role', 'ic']);
    expect(ic.code).toBe(10);
    expect((ic.result['pendingQuestions'] as { key: string }[]).map(({ key }) => key)).toEqual(['how did you hear about us', 'preferred work arrangement']);
    expect(await state('2')).toMatchObject({ role: 'ic' });
    expect((await state('2'))['profileFingerprint']).toBe(await applicationProfileFingerprint(await loadRole(home, 'ic')));
    expect((await state('2'))['profileFingerprint']).not.toBe((await state('1'))['profileFingerprint']);

    // The default role (lead) on a third job reuses the answers saved for it: straight to review.
    const again = await cli('3', [extra()]);
    expect(again.code).toBe(0);
    expect(again.result).toMatchObject({ status: 'review' });
    expect(await state('3')).toMatchObject({ role: 'lead' });
    expect(await statusOf('3', 'how did you hear about us')).toBe('filled');
    expect(await statusOf('3', 'why do you want to work here')).toBe('filled');

    // The tracker has the role of each application.
    const tracked = await new Tracker(await ensureHome(home)).list();
    expect(Object.fromEntries(tracked.map(({ appId, role }) => [appId, role]))).toEqual({
      [applicationId(target('1'))]: 'lead', [applicationId(target('2'))]: 'ic', [applicationId(target('3'))]: 'lead',
    });
    for (const run of [lead, resumed, ic, again]) expect(run.stderr).not.toContain('Zebulon');
  }, 480_000); // Four full engine runs in Chromium: slow when the whole suite shares the machine.
});
