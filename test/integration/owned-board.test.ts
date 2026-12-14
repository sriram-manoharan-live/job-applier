import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { launchBrowser } from '../../src/browser/launcher.ts';
import { commandRegistry } from '../../src/cli/commands/index.ts';
import { createRunCommand } from '../../src/cli/commands/run.ts';
import { createSubmitCommand } from '../../src/cli/commands/submit.ts';
import { main } from '../../src/cli/main.ts';
import { saveOwnedBoard } from '../../src/config/index.ts';
import { loadDriver } from '../../src/drivers/registry.ts';
import type { EngineDeps, Stage } from '../../src/engine/run.ts';
import { ensureHome, type HomePaths } from '../../src/home/layout.ts';
import { applicationId, ApplicationStore } from '../../src/state/index.ts';
import type { AtsTarget } from '../../src/types.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';

const fakeDriverDirectory = fileURLToPath(new URL('../fixtures/fake-driver/', import.meta.url));
const fixtureUrl = () => `${inject('fixtureOrigin')}/generic/form.html`;
const employer: AtsTarget = { ats: 'greenhouse', boardToken: 'employer-inc', jobId: '9', applyUrl: 'https://boards.greenhouse.io/employer-inc/jobs/9' };
const owned: AtsTarget = { ats: 'greenhouse', boardToken: 'my-test-board', jobId: '1', applyUrl: fixtureUrl() };

let home: HomePaths;
let profilePath: string;
beforeEach(async () => {
  home = await ensureHome(await mkdtemp(path.join(tmpdir(), 'ja-owned-int-')));
  vi.stubEnv('JOB_APPLIER_HOME', home.root);
  await mkdir(path.join(home.root, 'test-owned'), { mode: 0o700 });
  profilePath = path.join(home.root, 'test-owned', 'profile.json');
  await writeFile(profilePath, JSON.stringify(syntheticProfile({ dummy: false, testOwned: true })), { mode: 0o600 });
  await writeFile(path.join(home.root, 'resume.pdf'), '%PDF-1.4 fake', { mode: 0o600 });
  await writeFile(path.join(home.root, 'test-owned', 'resume.pdf'), '%PDF-1.4 fake', { mode: 0o600 });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home.root, { recursive: true, force: true });
});

function fakeDeps(target: AtsTarget) {
  return {
    resolve: vi.fn<EngineDeps['resolve']>(async () => target),
    getJobHints: vi.fn<EngineDeps['getJobHints']>(async () => ({ open: 'unknown' as const, expectedQuestions: [] })),
    detect: vi.fn<EngineDeps['detect']>(async (page) => ({ kind: 'detected', ats: 'greenhouse', via: 'page', frame: page.mainFrame() })),
    loadDriver: vi.fn<EngineDeps['loadDriver']>((ats) => loadDriver(ats, fakeDriverDirectory)),
    acquireLock: vi.fn<EngineDeps['acquireLock']>(async () => async () => undefined),
    launch: vi.fn<EngineDeps['launch']>(launchBrowser),
  };
}

async function cli(deps: ReturnType<typeof fakeDeps>, flags: string[], profile = profilePath) {
  const out = { write: vi.fn<(text: string) => void>() };
  const err = { write: vi.fn<(text: string) => void>() };
  const registry = {
    ...commandRegistry,
    ...Object.fromEntries((['resolve', 'detect', 'fill', 'review'] as Stage[]).map((stage) => [stage, createRunCommand(stage, deps)])),
    apply: createRunCommand('review', deps),
  };
  const code = await main([employer.applyUrl, '--json', '--headless', '--profile', profile, ...flags], out, err, { registry });
  return { code, result: JSON.parse(out.write.mock.calls.map(([text]) => text).join('') || 'null') as Record<string, unknown>, stderr: err.write.mock.calls.map(([text]) => text).join('') };
}

describe('the test-owned profile on an employer posting (R33)', () => {
  for (const flags of [['--live'], [], ['--live', '--no-ai']]) {
    it(`is refused before any lock or browser, with ${flags.join(' ') || 'dry-run'}`, async () => {
      await saveOwnedBoard(home.root, { ats: 'ashby', board: 'my-test-board', jobUrl: 'https://jobs.ashbyhq.com/my-test-board/1', confirmedAt: '2026-12-14T10:00:00.000Z' });
      const deps = fakeDeps(employer);
      const run = await cli(deps, flags);
      expect(run.code).toBe(20);
      expect(run.result).toMatchObject({ status: 'blocked', step: 'owned-board', exitCode: 20 });
      expect(run.stderr).toContain('only acts on the board you bound');
      expect(deps.acquireLock).not.toHaveBeenCalled();
      expect(deps.launch).not.toHaveBeenCalled();
      expect(deps.getJobHints).not.toHaveBeenCalled();
    });
  }

  it('is refused when no board is bound at all, and the flag is not needed inside test-owned/', async () => {
    await writeFile(profilePath, JSON.stringify(syntheticProfile({ dummy: false })), { mode: 0o600 });
    const deps = fakeDeps(employer);
    const run = await cli(deps, ['--live']);
    expect(run).toMatchObject({ code: 20, result: { step: 'owned-board' } });
    expect(run.stderr).toContain('apply owned bind');
    expect(deps.launch).not.toHaveBeenCalled();
  });

  it('is refused by resolve, detect, fill and review too, since they share the engine', async () => {
    for (const command of ['resolve', 'detect', 'fill', 'review']) {
      const deps = fakeDeps(employer);
      const out = { write: vi.fn() };
      const registry = { ...commandRegistry, [command]: createRunCommand(command as Stage, deps) };
      const code = await main([command, employer.applyUrl, '--json', '--profile', profilePath], out, { write: vi.fn() }, { registry });
      expect(code, command).toBe(20);
      expect(deps.launch).not.toHaveBeenCalled();
    }
  });

  it('proceeds on the bound board (dry run: nothing is submitted)', async () => {
    await saveOwnedBoard(home.root, { ats: 'greenhouse', board: 'my-test-board', jobUrl: 'https://boards.greenhouse.io/my-test-board/jobs/1', confirmedAt: '2026-12-14T10:00:00.000Z' });
    const deps = fakeDeps(owned);
    const run = await cli(deps, []);
    expect(run.result).toMatchObject({ status: 'review', exitCode: 0 });
    expect(deps.launch).toHaveBeenCalled();
  });

  it('does not restrict an ordinary profile', async () => {
    const plain = path.join(home.root, 'profile.json');
    await writeFile(plain, JSON.stringify(syntheticProfile({ dummy: true })), { mode: 0o600 });
    const deps = fakeDeps(owned);
    expect((await cli(deps, [], plain)).result).toMatchObject({ status: 'review' });
  });
});

describe('apply submit with the test-owned profile (R33)', () => {
  it('refuses a stored application on another board and audits the refusal', async () => {
    const store = new ApplicationStore(home);
    await store.create({ target: employer, mode: 'live', profileFingerprint: `p2:${'b'.repeat(64)}`, currentStep: 'review' });
    await store.update(applicationId(employer), {
      session: { id: '33333333-3333-4333-8333-333333333333', pid: process.pid, startedAt: '2026-12-09T11:00:00.000Z', reviewReachedAt: '2026-12-09T11:30:00.000Z' },
    });
    await saveOwnedBoard(home.root, { ats: 'ashby', board: 'my-test-board', jobUrl: 'https://jobs.ashbyhq.com/my-test-board/1', confirmedAt: '2026-12-14T10:00:00.000Z' });
    const submit = createSubmitCommand({ home: async () => home });
    const outcome = await submit({
      command: 'submit', args: [applicationId(employer)], options: { company: 'employer-inc', 'job-id': '9' }, mode: 'live',
      profileSource: { kind: 'file', path: profilePath }, profile: { testOwned: true } as never,
      io: { input: process.stdin, output: { write: vi.fn() }, isTTY: false }, protect: vi.fn(),
    } as never);
    expect(outcome).toMatchObject({ kind: 'blocked', message: expect.stringContaining('only acts on the board you bound') });
    expect(await readFile(path.join(home.root, 'audit.log'), 'utf8')).toContain('"outcome":"blocked"');
  });
});
