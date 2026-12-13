/* eslint-disable @typescript-eslint/no-explicit-any -- parsed CLI JSON is asserted on loosely */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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
import { applicationId } from '../../src/state/index.ts';
import type { AtsDriver, AtsTarget } from '../../src/types.ts';
import { fakeDriver } from '../fixtures/fake-driver/driver.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';

const url = () => `${inject('fixtureOrigin')}/generic/form.html`;
const target = (): AtsTarget => ({ ats: 'greenhouse', boardToken: 'acme', jobId: '1', applyUrl: url() });
const appId = applicationId(target());

let home: string;
const profilePath = () => path.join(home, 'profile.json');
const trackerFile = () => path.join(home, 'tracker.json');

beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'ja-track-'));
  vi.stubEnv('JOB_APPLIER_HOME', home);
  await writeFile(profilePath(), JSON.stringify(syntheticProfile({ dummy: true, answers: {} })), { mode: 0o600 });
  await writeFile(path.join(home, 'resume.pdf'), '%PDF-1.4 fake', { mode: 0o600 });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

function engine(driver: AtsDriver): Partial<EngineDeps> {
  const fixtures = fileURLToPath(new URL('../fixtures/fake-driver/', import.meta.url));
  return {
    resolve: async () => target(),
    getJobHints: async () => ({ open: 'unknown', expectedQuestions: [] }),
    detect: async (page) => ({ kind: 'detected', ats: 'greenhouse', via: 'page', frame: page.mainFrame() }),
    loadDriver: async (ats) => await loadDriver(ats, fixtures) && driver,
    acquireLock: async () => async () => undefined,
    launch: launchBrowser,
  };
}

async function apply(driver: AtsDriver, args: string[]) {
  const out = { write: vi.fn<(text: string) => void>() };
  const err = { write: vi.fn<(text: string) => void>() };
  const deps = engine(driver);
  const registry = { ...commandRegistry, apply: createRunCommand('review', deps), resume: createResumeCommand(deps) };
  const code = await main([...args, '--json', '--headless', '--profile', profilePath()], out, err,
    { registry, io: { input: new PassThrough(), isTTY: false } });
  return {
    code, result: JSON.parse(out.write.mock.calls[0]![0]) as Record<string, any>,
    stderr: err.write.mock.calls.map(([text]) => text).join(''),
  };
}

const answers = async (value: unknown) => {
  const file = path.join(home, 'answers.json');
  await writeFile(file, JSON.stringify(value), { mode: 0o600 });
  return file;
};
const tracked = async () => {
  const { result } = await apply(fakeDriver('review'), ['show', appId]);
  return result['trackedApplication'] as { status: string; events: { type: string; status: string; ref?: string; source: string }[] };
};
const timeline = (entry: Awaited<ReturnType<typeof tracked>>) => entry.events.map(({ type, status, ref }) => [type, status, ref]);

describe('the tracker follows the pipeline', () => {
  it('moves from draft through needs-input to at-review, then through the mailbox statuses by hand', async () => {
    const first = await apply(fakeDriver('needs-input'), [url()]);
    expect(first.code).toBe(10);
    expect(timeline(await tracked())).toEqual([
      ['created', 'draft', undefined],
      ['needs-input', 'needs-input', 'questions'],
    ]);
    expect((await apply(fakeDriver('review'), ['list'])).result['tracked']).toMatchObject([
      { appId, company: 'acme', status: 'needs-input', title: null },
    ]);

    const resumed = await apply(fakeDriver('needs-input'), ['resume', appId, '--answers', await answers({ 'Notice period': 'one month' })]);
    expect(resumed.code).toBe(0);
    const reviewed = await tracked();
    expect(reviewed.status).toBe('at-review');
    expect(timeline(reviewed).at(-1)).toEqual(['review', 'at-review', 'review']);

    // The candidate sends it by hand and reports the rest.
    for (const status of ['submitted', 'confirmed', 'interview', 'offer']) {
      expect((await apply(fakeDriver('review'), ['mark', appId, status])).code).toBe(0);
    }
    const refused = await apply(fakeDriver('review'), ['mark', appId, 'draft']);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain('Cannot move');
    const final = await tracked();
    expect(final.status).toBe('offer');
    expect(final.events.filter((event) => event.type === 'mark').map((event) => event.status))
      .toEqual(['submitted', 'confirmed', 'interview', 'offer']);
  });

  it('records a blocked run and a run that fails', async () => {
    expect((await apply(fakeDriver('blocked'), [url()])).code).toBe(20);
    expect(timeline(await tracked()).at(-1)).toEqual(['blocked', 'blocked', 'contact']);

    // A rerun that errors says so in the timeline and leaves the status where it was.
    expect((await apply(fakeDriver('error'), [url()])).code).toBe(1);
    const entry = await tracked();
    expect(timeline(entry).at(-1)).toEqual(['error', 'blocked', 'contact']);
    expect(entry.status).toBe('blocked');

    expect((await apply(fakeDriver('review'), [url()])).code).toBe(0);
    expect((await tracked()).status).toBe('at-review');
  });

  it('rebuilds a deleted or damaged tracker.json from the stored applications', async () => {
    await apply(fakeDriver('needs-input'), [url()]);
    await rm(trackerFile());

    const listed = await apply(fakeDriver('review'), ['list']);
    expect(listed.stderr).toContain('tracker.json was missing and has been rebuilt');
    expect(listed.result['tracked']).toMatchObject([{ appId, status: 'needs-input', company: 'acme' }]);
    expect(JSON.parse(await readFile(trackerFile(), 'utf8'))).toMatchObject({ schemaVersion: 1, applications: [{ appId }] });

    await writeFile(trackerFile(), '{"truncated', { mode: 0o600 });
    const again = await apply(fakeDriver('review'), ['list']);
    expect(again.stderr).toContain('tracker.json was unreadable and has been rebuilt');
    expect(again.result['tracked']).toMatchObject([{ appId, status: 'needs-input' }]);
  });

  it('keeps going, and says so in the step log, when the tracker cannot be updated', async () => {
    // A directory where the lock file belongs: every tracker update fails.
    await mkdir(`${trackerFile()}.guard`);
    const run = await apply(fakeDriver('needs-input'), [url()]);
    expect(run.code).toBe(10);
    expect(run.result).toMatchObject({ appId, status: 'needs-input' });
    const log = await readFile(path.join(home, 'applications', appId, 'steps.log'), 'utf8');
    expect(log).toContain('tracker:');
  });
});
