import { spawn } from 'node:child_process';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureHome, type HomePaths } from '../../../src/home/layout.ts';
import {
  acquireApplicationLock, ApplicationStore, hostLockHolder, openRuns, recordStop, recoverStale, runIsLive, stopRun, type ApplicationState,
} from '../../../src/state/index.ts';

const fingerprint = `p2:${'1'.repeat(64)}`;
const HOST = 'jobs.sessions.test';
const target = (jobId: string, host = HOST) =>
  ({ ats: 'greenhouse', jobId, boardToken: 'fixture', applyUrl: `https://${host}/apply/${jobId}` }) as const;
const session = (pid: number, extra: { endedAt?: string; reviewReachedAt?: string } = {}) =>
  ({ id: crypto.randomUUID(), pid, startedAt: '2026-01-01T00:00:00.000Z', reviewReachedAt: extra.reviewReachedAt ?? null, ...(extra.endedAt && { endedAt: extra.endedAt }) });
let home: HomePaths;
let store: ApplicationStore;

beforeEach(async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ja-sessions-'));
  // Run locks live under the user's home directory: point it at the temp tree.
  vi.stubEnv('HOME', root);
  home = await ensureHome(path.join(root, '.job-applier'));
  store = new ApplicationStore(home);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(path.dirname(home.root), { recursive: true, force: true });
});

async function application(jobId: string, progress: Partial<Pick<ApplicationState, 'session' | 'finished' | 'lastResult'>>, host = HOST) {
  const state = await store.create({ target: target(jobId, host), mode: 'dry-run', profileFingerprint: fingerprint, currentStep: 'fill' });
  return store.update(state.appId, progress);
}

describe('open runs', () => {
  it('sorts unended runs into live (their process holds the lock) and stale, and ignores ended or sent ones', async () => {
    const release = await acquireApplicationLock(HOST, 'dry-run');
    try {
      const live = await application('1', { session: session(process.pid) });
      // Another process's run on the same host: this process holds the lock, so it is gone.
      const other = await application('2', { session: session(process.pid + 100_000) });
      const elsewhere = await application('3', { session: session(process.pid) }, 'other.sessions.test');
      await application('4', { session: session(process.pid, { endedAt: '2026-01-01T00:01:00.000Z' }) });
      await application('5', {});
      await application('6', { session: session(process.pid), finished: true, lastResult: { status: 'submitted', step: 'submit' } });
      const runs = await openRuns(store);
      expect(runs.live.map((state) => state.appId)).toEqual([live.appId]);
      expect(runs.stale.map((state) => state.appId).sort()).toEqual([other.appId, elsewhere.appId].sort());
      expect(await runIsLive(live)).toBe(true);
      expect(await runIsLive(other)).toBe(false);
    } finally {
      await release();
    }
  });
});

describe('recordStop and recoverStale', () => {
  it('records a stop at the step reached, closes the session, and leaves a sent application alone', async () => {
    const open = await application('1', { session: session(4242) });
    const stopped = (await recordStop(store, open.appId, 'cancelled', new Date('2026-02-01T00:00:00Z')))!;
    expect(stopped.lastResult).toEqual({ status: 'cancelled', step: 'fill' });
    expect(stopped.session).toMatchObject({ pid: 4242, endedAt: '2026-02-01T00:00:00.000Z' });
    // An ended session keeps its end; none stays none.
    expect((await recordStop(store, open.appId, 'interrupted'))!.session!.endedAt).toBe('2026-02-01T00:00:00.000Z');
    const fresh = await application('2', {});
    expect((await recordStop(store, fresh.appId, 'cancelled'))!.session).toBeUndefined();
    const sent = await application('3', { finished: true, lastResult: { status: 'submitted', step: 'submit' } });
    expect(await recordStop(store, sent.appId, 'cancelled')).toBeUndefined();
    expect(await recordStop(store, 'f'.repeat(64), 'cancelled')).toBeUndefined();
  });

  it('marks only stale runs interrupted, and tracks each', async () => {
    const stale = await application('1', { session: session(process.pid + 100_000) });
    const release = await acquireApplicationLock('live.sessions.test', 'dry-run');
    try {
      const live = await application('2', { session: session(process.pid) }, 'live.sessions.test');
      const track = vi.fn(async () => undefined);
      expect(await recoverStale(store, track)).toEqual([stale.appId]);
      expect(track).toHaveBeenCalledWith(expect.objectContaining({ appId: stale.appId, lastResult: { status: 'interrupted', step: 'fill' } }));
      expect((await store.load(live.appId))!.lastResult).toBeNull();
      // Nothing is stale twice.
      expect(await recoverStale(store, track)).toEqual([]);
    } finally {
      await release();
    }
  });

  it('skips a stale run that was sent in the meantime', async () => {
    const stale = await application('1', { session: session(process.pid + 100_000) });
    const load = store.load.bind(store);
    let calls = 0;
    // The listing sees it open; by the time it is recorded it was sent.
    vi.spyOn(store, 'load').mockImplementation(async (appId) => {
      const state = (await load(appId))!;
      return ++calls > 1 ? { ...state, finished: true } : state;
    });
    expect(await recoverStale(store, vi.fn())).toEqual([]);
    expect(stale.appId).toMatch(/^[a-f0-9]{64}$/);
  });
});

describe('a lock whose holder has not said who it is', () => {
  it('counts the run as live, but never signals it', async () => {
    const release = await acquireApplicationLock(HOST, 'dry-run');
    try {
      const locks = path.join(home.root, 'locks');
      const record = (await readdir(locks)).find((name) => name.startsWith('host-') && name.endsWith('.lock'))!;
      await writeFile(path.join(locks, record), '{', { mode: 0o600 });
      const state = await application('1', { session: session(process.pid + 100_000) });
      expect(await runIsLive(state)).toBe(true);
      const kill = vi.fn();
      expect(await stopRun(state, { kill })).toBe(false);
      expect(kill).not.toHaveBeenCalled();
    } finally {
      await release();
    }
  });
});

describe('stopRun', () => {
  it('signals only a live run whose process says it holds the lock', async () => {
    const kill = vi.fn();
    expect(await stopRun(await application('1', { session: session(process.pid) }), { kill })).toBe(false);
    const release = await acquireApplicationLock(HOST, 'dry-run');
    try {
      expect(await stopRun(await application('2', { session: session(process.pid + 100_000) }), { kill })).toBe(false);
      expect(await stopRun(await application('3', { session: session(process.pid, { endedAt: '2026-01-01T00:01:00.000Z' }) }), { kill })).toBe(false);
      expect(kill).not.toHaveBeenCalled();
    } finally {
      await release();
    }
  });

  it('sends SIGTERM and waits for the lock to be released', async () => {
    const release = await acquireApplicationLock(HOST, 'dry-run');
    const state = await application('1', { session: session(process.pid) });
    const kill = vi.fn((_pid: number, signal: NodeJS.Signals) => { if (signal === 'SIGTERM') setTimeout(() => void release(), 30); });
    expect(await stopRun(state, { kill, pollMs: 5 })).toBe(true);
    expect(kill.mock.calls).toEqual([[process.pid, 'SIGTERM']]);
  });

  it('sends SIGKILL when SIGTERM is not enough, and reports a run that still does not stop', async () => {
    const release = await acquireApplicationLock(HOST, 'dry-run');
    const state = await application('1', { session: session(process.pid) });
    const kill = vi.fn((_pid: number, signal: NodeJS.Signals) => {
      if (signal === 'SIGTERM') throw Object.assign(new Error('gone'), { code: 'ESRCH' });
      void release();
    });
    expect(await stopRun(state, { kill, graceMs: 2_000, pollMs: 5 })).toBe(true);
    expect(kill.mock.calls.map(([, signal]) => signal)).toEqual(['SIGTERM', 'SIGKILL']);
    const again = await acquireApplicationLock(HOST, 'dry-run');
    try {
      expect(await stopRun(state, { kill: vi.fn(), graceMs: 10, pollMs: 5 })).toBe(false);
    } finally {
      await again();
    }
  });

  it('stops a real process by default', async () => {
    const lockUrl = new URL('../../../src/state/index.ts', import.meta.url).href;
    const child = spawn(process.execPath, ['--input-type=module', '--eval', `
      import { acquireApplicationLock } from ${JSON.stringify(lockUrl)};
      await acquireApplicationLock(${JSON.stringify(HOST)}, 'dry-run');
      console.log('locked');
      setInterval(() => undefined, 1000);
    `], { cwd: fileURLToPath(new URL('../../../src/', import.meta.url)), stdio: ['ignore', 'pipe', 'inherit'] });
    await new Promise<void>((resolve) => child.stdout.once('data', () => resolve()));
    expect(await hostLockHolder(HOST)).toEqual({ held: true, pid: child.pid });
    const state = await application('1', { session: session(child.pid!) });
    expect(await stopRun(state)).toBe(true);
    expect(await hostLockHolder(HOST)).toEqual({ held: false });
  });
});
