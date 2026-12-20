/* eslint-disable @typescript-eslint/no-explicit-any -- parsed CLI JSON is asserted on loosely */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commandRegistry } from '../../../src/cli/commands/index.ts';
import { createListCommand, createMarkCommand, createShowCommand } from '../../../src/cli/commands/tracker.ts';
import { main } from '../../../src/cli/main.ts';
import { ensureHome, type HomePaths } from '../../../src/home/layout.ts';
import { ApplicationStore } from '../../../src/state/index.ts';
import { Tracker } from '../../../src/tracker/index.ts';
import { syntheticProfile } from '../profile/fixture.ts';

let clock = new Date('2026-03-01T10:00:00Z');
const now = () => clock;
let home: HomePaths;
let ids: string[];

async function track(jobId: string, boardToken: string) {
  const state = await new ApplicationStore(home, { now }).create({
    target: { ats: 'greenhouse', jobId, boardToken, applyUrl: `https://boards.jobhost.test/${boardToken}/jobs/${jobId}` },
    mode: 'dry-run', profileFingerprint: `p2:${'1'.repeat(64)}`, currentStep: 'start',
  });
  await new Tracker(home, { now }).upsert(state);
  clock = new Date(clock.getTime() + 60_000);
  return state.appId;
}

beforeEach(async () => {
  clock = new Date('2026-03-01T10:00:00Z');
  home = await ensureHome(await mkdtemp(path.join(tmpdir(), 'ja-tracker-cli-')));
  await writeFile(path.join(home.root, 'profile.json'), JSON.stringify(syntheticProfile()), { mode: 0o600 });
  ids = [await track('1', 'acme'), await track('2', 'globex')];
});
afterEach(async () => {
  await rm(home.root, { recursive: true, force: true });
});

async function apply(...argv: string[]) {
  const out = { write: vi.fn() };
  const err = { write: vi.fn() };
  const deps = { home: async () => home, now };
  const code = await main([...argv, '--json', '--profile', path.join(home.root, 'profile.json')], out, err, {
    start: async () => undefined,
    registry: {
      ...commandRegistry,
      list: createListCommand(deps), mark: createMarkCommand(deps), show: createShowCommand(deps),
    },
  });
  const stdout = out.write.mock.calls.map(([text]) => text as string).join('');
  return {
    code, result: JSON.parse(stdout) as Record<string, any>,
    stderr: err.write.mock.calls.map(([text]) => text as string).join(''),
  };
}

describe('apply list', () => {
  it('prints one row per application, newest first, and the summaries as JSON', async () => {
    const { code, result, stderr } = await apply('list');

    expect(code).toBe(0);
    expect(result).toMatchObject({ status: 'review', step: 'list' });
    expect(result.tracked.map((entry: { appId: string }) => entry.appId)).toEqual([ids[1], ids[0]]);
    expect(result.tracked[0]).toEqual({
      appId: ids[1], ats: 'greenhouse', company: 'globex', title: null, jobUrl: 'https://boards.jobhost.test/globex/jobs/2',
      status: 'draft', createdAt: '2026-03-01T10:01:00.000Z', updatedAt: '2026-03-01T10:01:00.000Z',
    });
    expect(stderr).toContain(`${ids[1]!.slice(0, 12)}  draft              globex  -  2026-03-01T10:01:00.000Z`);
    expect(stderr.indexOf('globex')).toBeLessThan(stderr.indexOf('acme'));
  });

  it('filters by status', async () => {
    await apply('mark', ids[0]!, 'submitted');
    const { result, stderr } = await apply('list', '--status', 'submitted');
    expect(result.tracked.map((entry: { company: string }) => entry.company)).toEqual(['acme']);
    expect(stderr).not.toContain('globex');
  });

  it('says so when nothing is tracked', async () => {
    const { result, stderr } = await apply('list', '--status', 'offer');
    expect(result.tracked).toEqual([]);
    expect(stderr).toContain('No tracked applications.');
  });

  it('refuses a status it does not know', async () => {
    const { code, stderr } = await apply('list', '--status', 'hired');
    expect(code).toBe(1);
    expect(stderr).toContain('Unknown status "hired"; use one of: draft, needs-input');
  });

  it('tells the candidate when it had to rebuild the tracker', async () => {
    await rm(path.join(home.root, 'tracker.json'));
    const { result, stderr } = await apply('list');
    expect(result.tracked).toHaveLength(2);
    expect(stderr).toContain('Note: tracker.json was missing and has been rebuilt');
  });
});

describe('apply mark', () => {
  it('moves an application, keeps the note, and accepts the start of its ID', async () => {
    const { code, result, stderr } = await apply('mark', ids[0]!.slice(0, 12), 'submitted', '--note', 'sent by hand');
    expect(code).toBe(0);
    expect(stderr).toContain(`${ids[0]!.slice(0, 12)} is now submitted.`);
    expect(result).toMatchObject({ appId: ids[0], step: 'mark', trackedApplication: { status: 'submitted' } });
    expect(result.trackedApplication.events.at(-1)).toMatchObject({ type: 'mark', status: 'submitted', note: 'sent by hand', source: 'cli' });
  });

  it('refuses a move the lifecycle does not allow', async () => {
    const { code, stderr } = await apply('mark', ids[0]!, 'offer');
    expect(code).toBe(1);
    expect(stderr).toContain(`Cannot move ${ids[0]!.slice(0, 8)} from draft to offer; allowed:`);
    expect((await apply('show', ids[0]!)).result.trackedApplication.status).toBe('draft');
  });

  it.each([
    [['mark', 'a'.repeat(64), 'submitted'], 'No tracked application has that ID'],
    [['mark', 'x', 'hired'], 'Unknown status "hired"'],
    [['mark', 'x'], 'mark requires an appId and a status'],
    [['mark', 'x', 'submitted', 'extra'], 'mark requires an appId and a status'],
    [['list', 'extra'], 'list does not accept positional arguments'],
    [['show'], 'show requires exactly one URL or appId'],
    [['mark', 'x', 'submitted', '--status', 'draft'], '--status is only valid with list'],
    [['list', '--note', 'n'], '--note is only valid with mark'],
  ])('%j fails with a clear message', async (argv, message) => {
    const { code, stderr } = await apply(...argv);
    expect(code).toBe(1);
    expect(stderr).toContain(message);
  });
});

describe('apply show', () => {
  it('prints the application with its timeline', async () => {
    await apply('mark', ids[0]!, 'submitted', '--note', 'applied via site');
    await apply('mark', ids[0]!, 'interview');
    const { code, result, stderr } = await apply('show', ids[0]!);

    expect(code).toBe(0);
    expect(result.trackedApplication.events.map((event: { type: string; status: string }) => `${event.type}:${event.status}`))
      .toEqual(['created:draft', 'mark:submitted', 'mark:interview']);
    expect(stderr).toContain('acme  (no title)  interview');
    expect(stderr).toContain('greenhouse https://boards.jobhost.test/acme/jobs/1');
    expect(stderr).toContain(`ID ${ids[0]}`);
    expect(stderr).toMatch(/created {2}-> draft {2}\[cli\] {2}"Dry run"\n/);
    expect(stderr).toMatch(/mark {2}-> submitted {2}\[cli\] mark {2}"applied via site"/);
  });

  it('shows a title and job URL once they are known, and fails on an unknown application', async () => {
    const path_ = path.join(home.root, 'tracker.json');
    const file = JSON.parse(await (await import('node:fs/promises')).readFile(path_, 'utf8'));
    file.applications[0].title = 'Staff Engineer';
    file.applications[0].jobUrl = null;
    await writeFile(path_, JSON.stringify(file), { mode: 0o600 });

    const shown = await apply('show', file.applications[0].appId);
    expect(shown.stderr).toContain('Staff Engineer');
    expect(shown.stderr).toContain('(no job URL)');
    expect((await apply('show', 'b'.repeat(64))).code).toBe(1);
  });
});

describe('default wiring', () => {
  it('registers the commands against the real home', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ja-tracker-default-'));
    vi.stubEnv('JOB_APPLIER_HOME', root);
    try {
      const out = { write: vi.fn() };
      const err = { write: vi.fn() };
      const code = await main(['list', '--json', '--profile', path.join(home.root, 'profile.json')], out, err, { start: async () => undefined });
      expect(code).toBe(0);
      expect(JSON.parse(out.write.mock.calls[0]![0] as string)).toMatchObject({ step: 'list', tracked: [] });
    } finally {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  });
});
