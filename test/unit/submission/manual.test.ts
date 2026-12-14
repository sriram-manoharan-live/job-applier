import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureHome, type HomePaths } from '../../../src/home/layout.ts';
import { readAudit } from '../../../src/state/index.ts';
import { ApplicationStore } from '../../../src/state/index.ts';
import { watchManualSubmit } from '../../../src/submission/manual.ts';
import { attemptSubmit, recordCandidateSubmit, recordDeclined, type LiveSession } from '../../../src/submission/session.ts';
import type { AtsDriver, RunContext } from '../../../src/types.ts';
import { appId, target } from './support.ts';

const sessionId = '44444444-4444-4444-8444-444444444444';
let home: HomePaths;
let store: ApplicationStore;
beforeEach(async () => {
  home = await ensureHome(await mkdtemp(path.join(tmpdir(), 'ja-manual-')));
  store = new ApplicationStore(home);
  await store.create({ target, mode: 'live', profileFingerprint: `p2:${'b'.repeat(64)}`, currentStep: 'review' });
  await store.update(appId, {
    session: { id: sessionId, pid: process.pid, startedAt: '2026-12-09T11:00:00.000Z', reviewReachedAt: '2026-12-09T11:30:00.000Z' },
  });
});
afterEach(async () => {
  await rm(home.root, { recursive: true, force: true });
});

function liveSession(overrides: Partial<LiveSession> = {}): LiveSession {
  const submitApplication = vi.fn(async () => ({ kind: 'submitted' as const }));
  const driver = {
    ats: 'greenhouse', matches: () => true, confirm: async () => true, steps: async function* () { /* none */ },
    dangerousActions: [], submitApplication,
  } as unknown as AtsDriver;
  return {
    sessionId, appId, target, mode: 'live', profile: {}, driver, context: { appId } as RunContext,
    authority: { issue: vi.fn(), consume: vi.fn() } as never, store, home, emailClient: undefined,
    now: () => new Date('2026-12-14T15:00:00.000Z'), isAlive: () => true, busy: false, spent: false, ...overrides,
  };
}

const audit = async () => (await readAudit(home)).map(({ outcome, by }) => ({ outcome, ...(by && { by }) }));
const never = new Promise<void>(() => undefined);

describe('recordCandidateSubmit (R34)', () => {
  it('records the candidate\'s own click like a submission, finishes the application and blocks later clicks', async () => {
    const live = liveSession();
    expect(await recordCandidateSubmit(live)).toBe(true);
    expect(await audit()).toEqual([{ outcome: 'submitted', by: 'candidate' }]);
    expect(await store.load(appId)).toMatchObject({ finished: true, lastResult: { status: 'submitted', step: 'submit' } });
    expect(live).toMatchObject({ spent: true, busy: false });
    // The tool never clicks after the candidate did; the refusal is itself audited.
    expect(await attemptSubmit(live, { company: 'Acme-Corp', jobId: '4012' }, async () => undefined))
      .toMatchObject({ kind: 'blocked', message: expect.stringContaining('already submitted') });
    expect(live.driver.submitApplication).not.toHaveBeenCalled();
    expect(await recordCandidateSubmit(live)).toBe(false);
    expect(await audit()).toEqual([{ outcome: 'submitted', by: 'candidate' }, { outcome: 'blocked' }]);
  });

  it('records nothing while the tool is submitting', async () => {
    expect(await recordCandidateSubmit(liveSession({ busy: true }))).toBe(false);
    expect(await audit()).toEqual([]);
  });
});

describe('recordDeclined (R34)', () => {
  it('records a window closed with nothing sent', async () => {
    expect(await recordDeclined(liveSession())).toBe(true);
    expect(await audit()).toEqual([{ outcome: 'declined' }]);
    expect(await store.load(appId)).toMatchObject({ finished: false });
  });

  it.each([
    ['the tool has clicked', () => liveSession({ spent: true })],
    ['a submission is in progress', () => liveSession({ busy: true })],
  ])('records nothing when %s', async (_name, make) => {
    expect(await recordDeclined(make())).toBe(false);
    expect(await audit()).toEqual([]);
  });

  it('records nothing once the application is finished', async () => {
    await store.update(appId, { finished: true, lastResult: { status: 'submitted', step: 'submit' } });
    expect(await recordDeclined(liveSession())).toBe(false);
  });
});

describe('watchManualSubmit (R34)', () => {
  it('records the candidate\'s click once and stops watching', async () => {
    const live = liveSession();
    const say = vi.fn();
    const confirmed = vi.fn().mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('page moved')).mockResolvedValue(true);
    await watchManualSubmit(live, { confirmed, closed: never, say, pollMs: 1 });
    expect(confirmed).toHaveBeenCalledTimes(3);
    expect(say).toHaveBeenCalledWith(expect.stringContaining('you submitted'));
    expect(await audit()).toEqual([{ outcome: 'submitted', by: 'candidate' }]);
  });

  it('records a declined application when the window closes without a submission', async () => {
    let close!: () => void;
    const closed = new Promise<void>((resolve) => { close = resolve; });
    const say = vi.fn();
    const watching = watchManualSubmit(liveSession(), { confirmed: async () => false, closed, say, pollMs: 1 });
    close();
    await watching;
    expect(say).toHaveBeenCalledWith(expect.stringContaining('declined'));
    expect(await audit()).toEqual([{ outcome: 'declined' }]);
  });

  it('writes nothing when the tool submitted: its own path recorded it', async () => {
    const live = liveSession({ spent: true });
    const say = vi.fn();
    await watchManualSubmit(live, { confirmed: async () => true, closed: Promise.resolve(), say });
    expect(say).not.toHaveBeenCalled();
    expect(await readFile(path.join(home.root, 'audit.log'), 'utf8').catch(() => '')).toBe('');
  });

  it('says nothing and writes nothing when the window closes after the application was sent', async () => {
    await store.update(appId, { finished: true, lastResult: { status: 'submitted', step: 'submit' } });
    const say = vi.fn();
    await watchManualSubmit(liveSession(), { confirmed: async () => false, closed: Promise.resolve(), say });
    expect(say).not.toHaveBeenCalled();
    expect(await audit()).toEqual([]);
  });
});
