import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commandRegistry } from '../../../src/cli/commands/index.ts';
import { createPruneCommand } from '../../../src/cli/commands/prune.ts';
import { main } from '../../../src/cli/main.ts';
import { ensureHome, type HomePaths } from '../../../src/home/layout.ts';
import { appendAudit, ApplicationStore } from '../../../src/state/index.ts';
import { syntheticProfile } from '../profile/fixture.ts';

const now = new Date('2026-12-11T12:00:00.000Z');
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);
const job = (jobId: string) => ({
  target: { ats: 'greenhouse' as const, jobId, applyUrl: 'https://boards.greenhouse.io/acme/jobs/1' },
  mode: 'dry-run' as const, profileFingerprint: `p2:${'1'.repeat(64)}`, currentStep: 'start',
});

let home: HomePaths;
beforeEach(async () => {
  home = await ensureHome(await mkdtemp(path.join(tmpdir(), 'ja-prune-')));
  vi.stubEnv('JOB_APPLIER_HOME', home.root);
  await writeFile(path.join(home.root, 'profile.json'), JSON.stringify(syntheticProfile()), { mode: 0o600 });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home.root, { recursive: true, force: true });
});

/** An application finished `days` ago, or still unfinished. */
async function application(jobId: string, days: number, finished: boolean) {
  const store = new ApplicationStore(home, { now: () => daysAgo(days) });
  const { appId } = await store.create(job(jobId));
  if (finished) await store.update(appId, { finished: true, lastResult: { status: 'submitted', step: 'submit' } });
  return appId;
}

async function apply(...argv: string[]) {
  const out = { write: vi.fn() };
  const err = { write: vi.fn() };
  const code = await main([...argv, '--json', '--profile', path.join(home.root, 'profile.json')], out, err, {
    registry: { ...commandRegistry, prune: createPruneCommand({ now: () => now }) },
  });
  return { code, result: JSON.parse(out.write.mock.calls[0]![0] as string) as Record<string, unknown>, err };
}

describe('apply prune', () => {
  it('removes finished applications older than the cutoff, keeping newer ones, unfinished ones and the audit log', async () => {
    const old = await application('1', 100, true);
    const recent = await application('2', 10, true);
    const unfinished = await application('3', 200, false);
    await appendAudit(home, { appId: old, ats: 'greenhouse', jobId: '1', timestamp: daysAgo(100).toISOString(), outcome: 'submitted' });
    const audit = await readFile(path.join(home.root, 'audit.log'));

    const { code, result, err } = await apply('prune', '--older-than', '90d');

    expect(code).toBe(0);
    expect(result).toMatchObject({ status: 'review', step: 'prune', pruned: [old] });
    expect(err.write).toHaveBeenCalledWith(expect.stringContaining('Removed 1 finished application(s) older than 90 day(s)'));
    const store = new ApplicationStore(home);
    expect(await store.load(old)).toBeUndefined();
    expect(await store.load(recent)).toBeDefined();
    expect(await store.load(unfinished)).toBeDefined();
    expect(await readFile(path.join(home.root, 'audit.log'))).toEqual(audit);
  });

  it('takes a bare number as days, and reports when nothing is old enough', async () => {
    await application('1', 100, true);
    expect((await apply('prune', '--older-than', '365')).result).toMatchObject({ pruned: [] });
    expect((await apply('prune', '--older-than', '99.5')).result).toMatchObject({ pruned: [expect.any(String)] });
  });

  it('uses the real clock and home by default', async () => {
    const old = await application('1', 100, true);
    const out = { write: vi.fn() };
    expect(await main(['prune', '--older-than', '90d', '--json', '--profile', path.join(home.root, 'profile.json')], out, { write: vi.fn() })).toBe(0);
    expect(JSON.parse(out.write.mock.calls[0]![0] as string)).toMatchObject({ pruned: [old] });
    expect(await new ApplicationStore(home).load(old)).toBeUndefined();
  });
});
