import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { launchBrowser } from '../../src/browser/launcher.ts';
import { commandRegistry } from '../../src/cli/commands/index.ts';
import { createRunCommand } from '../../src/cli/commands/run.ts';
import { main } from '../../src/cli/main.ts';
import { loadDriver } from '../../src/drivers/registry.ts';
import type { EngineDeps, Stage } from '../../src/engine/run.ts';
import { normalizeQuestionKey } from '../../src/profile/index.ts';
import { applicationId } from '../../src/state/index.ts';
import type { AtsTarget } from '../../src/types.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';

const url = (query = '') => `${inject('fixtureOrigin')}/workday/apply.html${query}`;
const target = (applyUrl: string): AtsTarget => ({ ats: 'workday', tenant: 'acme', jobId: 'R1', applyUrl });

let home: string;
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'ja-workday-'));
  vi.stubEnv('JOB_APPLIER_HOME', home);
  await writeFile(path.join(home, 'profile.json'), JSON.stringify(syntheticProfile({
    dummy: true,
    address: { line1: 'Building 1', city: 'Springfield', state: 'NY', postalCode: '00000', country: 'United States' },
    phoneType: 'Mobile',
    answers: {
      [normalizeQuestionKey('How Did You Hear About Us?')]: 'Job board',
      [normalizeQuestionKey('Have you previously worked for this company?')]: false,
    },
  })), { mode: 0o600 });
  await writeFile(path.join(home, 'resume.pdf'), '%PDF-1.4 fake', { mode: 0o600 });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

async function apply(applyUrl: string) {
  const deps: Partial<EngineDeps> = {
    resolve: async () => target(applyUrl),
    getJobHints: async () => ({ open: 'unknown', expectedQuestions: [] }),
    detect: async (page) => ({ kind: 'detected', ats: 'workday', via: 'page', frame: page.mainFrame() }),
    loadDriver: (ats) => loadDriver(ats),
    acquireLock: async () => async () => undefined,
    launch: launchBrowser,
  };
  const out = { write: vi.fn<(text: string) => void>() };
  const err = { write: vi.fn<(text: string) => void>() };
  const registry = {
    ...commandRegistry,
    ...Object.fromEntries((['resolve', 'detect', 'fill', 'review'] as Stage[]).map((stage) => [stage, createRunCommand(stage, deps)])),
    apply: createRunCommand('review', deps),
  };
  const code = await main([applyUrl, '--json', '--headless', '--profile', path.join(home, 'profile.json')], out, err, { registry });
  const stdout = out.write.mock.calls.map(([text]) => text).join('');
  const stderr = err.write.mock.calls.map(([text]) => text).join('');
  const state = JSON.parse(await readFile(path.join(home, 'applications', applicationId(target(applyUrl)), 'state.json'), 'utf8')) as
    Record<string, unknown>;
  return { code, result: JSON.parse(stdout) as Record<string, unknown>, stderr, state };
}

describe('apply through the engine with the real Workday driver', () => {
  it('fills My Information and My Experience, records them, and asks for the answers it does not have', async () => {
    const run = await apply(url());
    expect(run.code).toBe(10);
    expect(run.result).toMatchObject({ status: 'needs-input', step: 'application-questions' });
    expect(run.state).toMatchObject({ completedSteps: ['my-information', 'my-experience'] });
    const fields = run.state['fields'] as { key: string; label?: string; status: string }[];
    expect(fields.map(({ status }) => status)).toEqual(Array(17).fill('filled'));
    expect(fields.slice(12).map(({ key }) => key)).toEqual(['resume', 'experience', 'education', 'websites', 'skills']);
    expect(fields.find(({ key }) => key === 'phoneNumber')?.label).toBe('Phone Number');
  });

  it('asks the candidate about a validation error it cannot fix, naming the field [R47]', async () => {
    const run = await apply(url('?reject=phone-number'));
    expect(run.code).toBe(10);
    expect(run.result).toMatchObject({
      status: 'needs-input', step: 'my-information',
      pendingQuestions: [{ key: 'phonenumber', label: 'Phone Number: Error: Phone Number is required', type: 'text', required: true }],
    });
    expect(run.state).toMatchObject({ completedSteps: ['my-information'], walker: { pageIndex: 1, pages: ['my-information'] } });
  });

  it('stops for answers it does not have', async () => {
    await writeFile(path.join(home, 'profile.json'), JSON.stringify(syntheticProfile({ dummy: true })), { mode: 0o600 });
    const run = await apply(url());
    expect(run.code).toBe(10);
    expect(run.result).toMatchObject({ status: 'needs-input', step: 'my-information' });
  });

  it('stops at the signed-out account wall as blocked:account-required, with nothing submitted', async () => {
    const run = await apply(url('?step=account'));
    expect(run.code).toBe(20);
    expect(run.result).toMatchObject({ status: 'blocked', blocked: { reason: 'account-required' } });
    expect(run.state).toMatchObject({ completedSteps: [] });
    expect(run.stderr).toContain('Workday needs a candidate account');
  });
});
