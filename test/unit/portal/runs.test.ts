/* eslint-disable @typescript-eslint/no-explicit-any -- JSON replies are asserted on loosely */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLogger, memorySink } from '../../../src/log/index.ts';
import { fileSource } from '../../../src/profile/index.ts';
import { JobRunner, startPortal, type Portal } from '../../../src/portal/index.ts';
import type { Spawner } from '../../../src/portal/jobs.ts';
import { listRuns, runnerHooks } from '../../../src/portal/runs.ts';
import { acquireApplicationLock, type ApplicationState } from '../../../src/state/index.ts';
import { Tracker } from '../../../src/tracker/index.ts';
import { call, fakeChild, seedHome, signIn, type Seeded } from './helpers.ts';

const TOKEN = 'launch-token-for-tests-0123456789abcdefghijk';
const HOST = 'boards.jobhost.test';
const sessionOf = (pid: number, reviewReachedAt: string | null = null) =>
  ({ id: crypto.randomUUID(), pid, startedAt: '2026-01-01T00:00:00.000Z', reviewReachedAt });

let portal: Portal | undefined;
let seeded: Seeded;
let lockHome: string;
beforeEach(async () => {
  // Run locks live under the user's home directory: point it at a temp tree.
  lockHome = await mkdtemp(path.join(tmpdir(), 'ja-runs-'));
  vi.stubEnv('HOME', lockHome);
  seeded = await seedHome();
});
afterEach(async () => {
  await portal?.close();
  portal = undefined;
  vi.unstubAllEnvs();
  await rm(seeded.home.root, { recursive: true, force: true });
  await rm(lockHome, { recursive: true, force: true });
});

async function open(options: { runner?: JobRunner } = {}) {
  const made: ReturnType<typeof fakeChild>[] = [];
  const spawn = vi.fn<Spawner>(() => {
    const child = fakeChild();
    made.push(child);
    return Object.assign(child.child, { pid: 50_000 + made.length });
  });
  const runner = options.runner ?? new JobRunner({ spawn });
  portal = await startPortal({
    home: seeded.home, profileSource: fileSource(seeded.profilePath), mode: 'dry-run', token: TOKEN,
    logger: createLogger({ sink: memorySink() }), runner,
  });
  return { runner, made, session: await signIn(portal.url) };
}

const tracker = () => new Tracker(seeded.home, { applications: seeded.store });

describe('the runner hooks [SRI-126]', () => {
  it('reads where a run stands from its state and the tracker, and finds a new application by its process', async () => {
    const hooks = runnerHooks(seeded.store, tracker());
    const job = { id: 'f'.repeat(32), appId: null, kind: 'apply', state: 'running', queuedAt: '' } as const;
    expect(await hooks.observe!(job, 777)).toBeUndefined();
    expect(await hooks.observe!(job, undefined)).toBeUndefined();
    await seeded.store.update(seeded.appId, { session: sessionOf(777) });
    const seen = { appId: seeded.appId, ats: 'greenhouse', step: 'start', host: HOST, company: 'acme' };
    expect(await hooks.observe!(job, 777)).toEqual({ ...seen, window: true });
    // A known application whose session is another process's: no window of this run's yet.
    expect(await hooks.observe!({ ...job, appId: seeded.appId }, 778)).toEqual(seen);
    expect(await hooks.observe!({ ...job, appId: seeded.appId }, undefined)).toEqual(seen);
    await seeded.store.update(seeded.appId, { session: { ...sessionOf(777), endedAt: '2026-01-01T00:01:00.000Z' } });
    expect(await hooks.observe!(job, 777)).toBeUndefined();
    // Not tracked: no company to show.
    const bare = runnerHooks(seeded.store, { get: async () => { throw new Error('No tracked application'); } } as unknown as Tracker);
    expect(await bare.observe!({ ...job, appId: seeded.appId }, undefined)).toEqual({ appId: seeded.appId, ats: 'greenhouse', step: 'start', host: HOST });
    const titled = runnerHooks(seeded.store, { get: async () => ({ company: 'Acme', title: 'Engineer' }) } as unknown as Tracker);
    expect(await titled.observe!({ ...job, appId: seeded.appId }, undefined)).toMatchObject({ company: 'Acme', title: 'Engineer' });
    // An unreadable state says nothing.
    await writeFile(seeded.store.paths(seeded.appId).state, '{', { mode: 0o600 });
    expect(await hooks.observe!({ ...job, appId: seeded.appId }, 777)).toBeUndefined();
  });

  it('records a cancelled run in its state and the tracker, and leaves a sent one alone', async () => {
    const hooks = runnerHooks(seeded.store, tracker());
    await seeded.store.update(seeded.appId, { session: sessionOf(777) });
    await hooks.cancelled!(seeded.appId);
    expect(await seeded.store.load(seeded.appId)).toMatchObject({ lastResult: { status: 'cancelled', step: 'start' }, session: { endedAt: expect.any(String) } });
    const entry = await tracker().get(seeded.appId);
    expect(entry.status).toBe('cancelled');
    expect(entry.events.at(-1)).toMatchObject({ type: 'cancelled', source: 'portal', status: 'cancelled' });
    await seeded.store.update(seeded.appId, { finished: true, lastResult: { status: 'submitted', step: 'submit' } });
    await hooks.cancelled!(seeded.appId);
    expect((await seeded.store.load(seeded.appId))!.lastResult).toEqual({ status: 'submitted', step: 'submit' });
  });
});

describe('GET /api/jobs and cancel [SRI-126]', () => {
  it('lists the portal\'s runs, queued ones with their place, and the limit', async () => {
    const { session, runner, made } = await open();
    runner.limit = 1;
    const first = await call(session, 'POST', `/api/applications/${seeded.appId}/resume`, {});
    const second = await call(session, 'POST', '/api/apply', { url: 'https://other.jobhost.test/jobs/1' });
    expect(second.json()['job']).toMatchObject({ state: 'queued', position: 1 });
    const listed = (await call(session, 'GET', '/api/jobs')).json();
    expect(listed['limit']).toBe(1);
    expect(listed['runs']).toMatchObject([
      { id: (first.json()['job'] as any).id, appId: seeded.appId, kind: 'resume', state: 'running', company: 'acme', ats: 'greenhouse', step: 'start' },
      { kind: 'apply', state: 'queued', position: 1, host: 'other.jobhost.test' },
    ]);
    made[0]!.finish(0);
    await vi.waitFor(async () => expect((await call(session, 'GET', '/api/jobs')).json()['runs']).toMatchObject([{ kind: 'apply', state: 'running' }]), { timeout: 15_000 });
  });

  it('cancels a portal run: its process is stopped and the run recorded cancelled, never submitted', async () => {
    const { session, made } = await open();
    const { job } = (await call(session, 'POST', `/api/applications/${seeded.appId}/resume`, {})).json() as any;
    // The child has recorded its session.
    await seeded.store.update(seeded.appId, { session: sessionOf(50_001) });
    const reply = await call(session, 'POST', `/api/jobs/${job.id}/cancel`, {});
    expect(reply.status).toBe(200);
    expect(reply.json()['run']).toMatchObject({ id: job.id, stopping: true });
    expect(made[0]!.child.kill).toHaveBeenCalledWith('SIGTERM');
    expect(made[0]!.child.kill).not.toHaveBeenCalledWith('SIGUSR2');
    await vi.waitFor(async () => expect((await seeded.store.load(seeded.appId))!.lastResult).toEqual({ status: 'cancelled', step: 'start' }), { timeout: 15_000 });
    await vi.waitFor(async () => expect((await tracker().get(seeded.appId)).status).toBe('cancelled'), { timeout: 15_000 });
    await vi.waitFor(async () => expect((await call(session, 'GET', '/api/jobs')).json()['runs']).toEqual([]), { timeout: 15_000 });
    // A cancelled application can be started again.
    const again = await call(session, 'POST', `/api/applications/${seeded.appId}/resume`, {});
    expect(again.status).toBe(202);
  });

  it('follows one run by its ID until it has ended, and refuses an unknown one', async () => {
    const { session, made } = await open();
    const { job } = (await call(session, 'POST', `/api/applications/${seeded.appId}/resume`, {})).json() as any;
    expect((await call(session, 'GET', `/api/jobs/${job.id}`)).json()['run']).toMatchObject({ id: job.id, state: 'running', step: 'start' });
    made[0]!.finish(0, '{"status":"needs-input"}\n');
    await vi.waitFor(async () => expect((await call(session, 'GET', `/api/jobs/${job.id}`)).json()['run']).toMatchObject({ state: 'finished', status: 'needs-input' }), { timeout: 15_000 });
    const unknown = await call(session, 'GET', `/api/jobs/${'0'.repeat(32)}`);
    expect([unknown.status, unknown.json()]).toEqual([404, { error: 'No such run' }]);
  });

  it('opens a run\'s window only once its process can show it', async () => {
    const { session, made } = await open();
    const { job } = (await call(session, 'POST', `/api/applications/${seeded.appId}/resume`, {})).json() as any;
    const early = await call(session, 'POST', `/api/jobs/${job.id}/focus`, {});
    expect([early.status, early.json()]).toEqual([409, { error: 'That run has no window to open yet' }]);
    await seeded.store.update(seeded.appId, { session: sessionOf(50_001) });
    await call(session, 'GET', '/api/jobs');
    expect((await call(session, 'POST', `/api/jobs/${job.id}/focus`, {})).json()).toEqual({ focused: true });
    expect(made[0]!.child.kill).toHaveBeenCalledWith('SIGUSR2');
  });

  it('shows and cancels a run another process drives, while that process holds the run lock', async () => {
    const { session } = await open();
    expect((await call(session, 'GET', '/api/jobs')).json()['runs']).toEqual([]);
    const release = await acquireApplicationLock(HOST, 'dry-run');
    try {
      await seeded.store.update(seeded.appId, { session: sessionOf(process.pid, '2026-01-01T00:00:30.000Z') });
      expect((await call(session, 'GET', '/api/jobs')).json()['runs']).toEqual([{
        id: seeded.appId, appId: seeded.appId, kind: 'outside', mode: 'dry-run', state: 'at-review',
        ats: 'greenhouse', company: 'acme', step: 'start', startedAt: '2026-01-01T00:00:00.000Z',
      }]);
      // Its window is that process's own.
      expect((await call(session, 'POST', `/api/jobs/${seeded.appId}/focus`, {})).status).toBe(409);
      // Still filling, with a role and a titled entry.
      await seeded.store.update(seeded.appId, { session: sessionOf(process.pid) });
      const state = (await seeded.store.load(seeded.appId))!;
      vi.spyOn(seeded.store, 'list').mockResolvedValueOnce([{ appId: state.appId, state: { ...state, role: 'lead' } }]);
      const titled = { get: async () => ({ company: 'Acme', title: 'Engineer' }) } as unknown as Tracker;
      // Beside a run of the portal's own, for another application.
      const busy = new JobRunner({ spawn: () => fakeChild().child });
      busy.start(null, [], undefined, 'apply');
      expect(await listRuns({ runner: busy, store: seeded.store, tracker: titled })).toEqual([
        expect.objectContaining({ kind: 'apply', state: 'running' }),
        expect.objectContaining({ kind: 'outside', state: 'running', role: 'lead', company: 'Acme', title: 'Engineer' }),
      ]);
      await busy.stop();
    } finally {
      await release();
    }
    // Once its lock is gone it is not going any more.
    expect((await call(session, 'POST', `/api/jobs/${seeded.appId}/cancel`, {})).status).toBe(404);
  });

  it('stops an outside run through its process, and says when it would not stop', async () => {
    seeded = await seedHome();
    const stop = vi.fn<(state: ApplicationState) => Promise<boolean>>(async () => true);
    const { runRoutes } = await import('../../../src/portal/runs.ts');
    const routes = runRoutes({ runner: new JobRunner(), store: seeded.store, tracker: tracker(), stop });
    const cancel = routes.find(([method, pattern]) => method === 'POST' && pattern === '/api/jobs/:id/cancel')![2];
    const request = (id: string) => cancel({ params: { id }, query: new URLSearchParams(), body: async () => ({}) });
    await expect(request('1'.repeat(32))).rejects.toMatchObject({ status: 404 });
    await expect(request('e'.repeat(64))).rejects.toMatchObject({ status: 404 });
    vi.spyOn(seeded.store, 'load').mockRejectedValueOnce(new Error('Invalid stored application state'));
    await expect(request(seeded.appId)).rejects.toMatchObject({ status: 404 });
    const release = await acquireApplicationLock(HOST, 'dry-run');
    try {
      await seeded.store.update(seeded.appId, { session: sessionOf(process.pid) });
      expect(await request(seeded.appId)).toEqual({ json: { run: { id: seeded.appId, appId: seeded.appId, kind: 'outside', state: 'cancelled' } } });
      expect(stop).toHaveBeenCalledWith(expect.objectContaining({ appId: seeded.appId }));
      expect((await tracker().get(seeded.appId)).status).toBe('cancelled');
      // Recorded already, and sent since: nothing more to record.
      await seeded.store.update(seeded.appId, { session: sessionOf(process.pid), finished: true, lastResult: { status: 'submitted', step: 'submit' } });
      const sent = (await seeded.store.load(seeded.appId))!;
      vi.spyOn(seeded.store, 'load').mockResolvedValueOnce({ ...sent, finished: false });
      await request(seeded.appId);
      stop.mockResolvedValueOnce(false);
      vi.spyOn(seeded.store, 'load').mockResolvedValueOnce({ ...sent, finished: false });
      await expect(request(seeded.appId)).rejects.toMatchObject({ status: 409, message: 'The run did not stop; try again, or close its window' });
    } finally {
      await release();
    }
  });

  it('names the runs going when it refuses because of them', async () => {
    const { runner } = await open();
    runner.start(null, [], undefined, 'apply', 'dry-run', { host: 'a.test' });
    const { busyError } = await import('../../../src/portal/runs.ts');
    const refusal = await busyError({ runner, store: seeded.store, tracker: tracker() }, 'Wait');
    expect(refusal).toMatchObject({ status: 409, message: 'Wait', details: { runs: [{ kind: 'apply', state: 'running' }] } });
    expect(await listRuns({ runner, store: seeded.store, tracker: tracker() })).toHaveLength(1);
  });
});

describe('the portal at start [SRI-126]', () => {
  it('marks a run whose process is gone interrupted (resumable), not busy', async () => {
    await seeded.store.update(seeded.appId, { session: sessionOf(process.pid + 100_000) });
    const { session: signedIn } = await open();
    expect((await seeded.store.load(seeded.appId))!.lastResult).toEqual({ status: 'interrupted', step: 'start' });
    expect((await tracker().get(seeded.appId)).status).toBe('interrupted');
    expect((await call(signedIn, 'GET', '/api/jobs')).json()['runs']).toEqual([]);
    expect((await call(signedIn, 'POST', `/api/applications/${seeded.appId}/resume`, {})).status).toBe(202);
  });

  it('runs as many at once as config.json says, else 3, and starts when the config cannot be read', async () => {
    await writeFile(path.join(seeded.home.root, 'config.json'), JSON.stringify({ portal: { maxConcurrent: 5 } }), { mode: 0o600 });
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      portal = await startPortal({ home: seeded.home, profileSource: fileSource(seeded.profilePath), mode: 'dry-run', token: TOKEN });
      expect((await call(await signIn(portal.url), 'GET', '/api/jobs')).json()['limit']).toBe(5);
      await portal.close();
      await writeFile(path.join(seeded.home.root, 'config.json'), '{', { mode: 0o600 });
      portal = await startPortal({ home: seeded.home, profileSource: fileSource(seeded.profilePath), mode: 'dry-run', token: TOKEN });
      expect((await call(await signIn(portal.url), 'GET', '/api/jobs')).json()['limit']).toBe(3);
    } finally {
      stderr.mockRestore();
    }
  });

  it('starts even when stale runs cannot be recovered', async () => {
    vi.spyOn(seeded.store.constructor.prototype as { list: () => Promise<unknown> }, 'list').mockRejectedValueOnce(new Error('EACCES'));
    const { session: signedIn } = await open();
    expect((await call(signedIn, 'GET', '/api/session')).status).toBe(200);
    vi.restoreAllMocks();
  });
});
