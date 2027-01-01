import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cancelCommand, createCancelCommand } from '../../../src/cli/commands/cancel.ts';
import { createStatusCommand } from '../../../src/cli/commands/status.ts';
import type { CommandContext } from '../../../src/cli/commands/types.ts';
import { ensureHome, type HomePaths } from '../../../src/home/layout.ts';
import { acquireApplicationLock, ApplicationStore, type ApplicationState } from '../../../src/state/index.ts';
import { Tracker } from '../../../src/tracker/index.ts';

const HOST = 'boards.cancel.test';
const context = (...args: string[]) => ({ args } as CommandContext);
const sessionOf = (pid: number, reviewReachedAt: string | null = null) =>
  ({ id: crypto.randomUUID(), pid, startedAt: '2026-01-01T00:00:00.000Z', reviewReachedAt });
let root: string;
let home: HomePaths;
let store: ApplicationStore;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'ja-cancel-'));
  // Run locks live under the user's home directory.
  vi.stubEnv('HOME', root);
  vi.stubEnv('JOB_APPLIER_HOME', path.join(root, '.job-applier'));
  home = await ensureHome(path.join(root, '.job-applier'));
  store = new ApplicationStore(home);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

async function application(jobId: string, progress: Partial<Pick<ApplicationState, 'session'>> = {}, host = HOST) {
  const state = await store.create({
    target: { ats: 'greenhouse', jobId, applyUrl: `https://${host}/acme/jobs/${jobId}` },
    mode: 'dry-run', profileFingerprint: `p2:${'1'.repeat(64)}`, currentStep: 'fill',
  });
  await new Tracker(home).upsert(state);
  return store.update(state.appId, progress);
}

describe('apply cancel [SRI-126]', () => {
  it('refuses an unknown application and one with no run going', async () => {
    expect(await cancelCommand(context('nope'))).toMatchObject({ kind: 'error', message: 'No stored application has that ID' });
    expect(await cancelCommand(context())).toMatchObject({ kind: 'error' });
    const { appId } = await application('1', { session: sessionOf(process.pid) });
    expect(await cancelCommand(context(appId))).toMatchObject({ kind: 'error', appId, message: 'No run is going for that application: nothing to cancel.' });
  });

  it('stops the run, records it cancelled in its state and the tracker, and says how to start it again', async () => {
    const release = await acquireApplicationLock(HOST, 'dry-run');
    try {
      const { appId } = await application('1', { session: sessionOf(process.pid) });
      const stop = vi.fn(async () => true);
      const outcome = await createCancelCommand(async () => home, stop)(context(appId));
      expect(outcome).toMatchObject({ kind: 'review', appId, step: 'cancel' });
      expect(outcome.message).toContain('nothing was submitted');
      expect(outcome.message).toContain(`apply resume ${appId}`);
      expect(stop).toHaveBeenCalledWith(expect.objectContaining({ appId }));
      expect((await store.load(appId))!.lastResult).toEqual({ status: 'cancelled', step: 'fill' });
      const entry = await new Tracker(home).get(appId);
      expect(entry.status).toBe('cancelled');
      expect(entry.events.at(-1)).toMatchObject({ type: 'cancelled', source: 'cli' });
    } finally {
      await release();
    }
  });

  it('says when the run would not stop, and records nothing for an application sent meanwhile', async () => {
    const release = await acquireApplicationLock(HOST, 'dry-run');
    try {
      const { appId } = await application('1', { session: sessionOf(process.pid) });
      const failed = await createCancelCommand(async () => home, async () => false)(context(appId));
      expect(failed).toMatchObject({ kind: 'error', message: 'The run did not stop: close its window, or try again.' });
      expect((await store.load(appId))!.lastResult).toBeNull();
      const sent = createCancelCommand(async () => home, async () => {
        await store.update(appId, { finished: true, lastResult: { status: 'submitted', step: 'submit' } });
        return true;
      });
      expect(await sent(context(appId))).toMatchObject({ kind: 'review' });
      expect((await store.load(appId))!.lastResult).toEqual({ status: 'submitted', step: 'submit' });
    } finally {
      await release();
    }
  });
});

describe('apply status lists the runs going [SRI-126]', () => {
  it('puts running ones first, marks stale ones interrupted, and leaves the rest', async () => {
    const release = await acquireApplicationLock(HOST, 'dry-run');
    try {
      const going = await application('1', { session: sessionOf(process.pid) });
      const atReview = await application('2', { session: sessionOf(process.pid, '2026-01-01T00:00:10.000Z') });
      const stale = await application('3', { session: sessionOf(process.pid + 100_000) }, 'other.cancel.test');
      const idle = await application('4');
      const outcome = await createStatusCommand(async () => home)(context());
      const running = outcome.applications!.filter((item) => item.running).map((item) => item.appId).sort();
      expect(running).toEqual([going.appId, atReview.appId].sort());
      expect(outcome.message!.split('\n')[0]).toBe('Running now (apply cancel <appId> stops one):');
      expect(outcome.message).toContain(`  ${atReview.appId}  greenhouse 2  step fill  no result  (window open at review)`);
      expect(outcome.message).toContain(`${stale.appId}  greenhouse 3  step fill  interrupted at fill`);
      expect(outcome.applications!.find((item) => item.appId === idle.appId)).not.toHaveProperty('running');
      expect((await new Tracker(home).get(stale.appId)).status).toBe('interrupted');
    } finally {
      await release();
    }
    // Nothing going: no section.
    expect((await createStatusCommand(async () => home)(context())).message).not.toContain('Running now');
  });
});
