import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { CLI, DEFAULT_LIMIT, JobRunner, type Spawner } from '../../../src/portal/jobs.ts';
import { fakeChild } from './helpers.ts';

const RUN_ID = expect.stringMatching(/^[a-f0-9]{32}$/);
const AT = expect.any(String);
const A = 'a'.repeat(64);
const REVIEW = `{"status":"review","step":"review","appId":"${A}"}\n`;

/** A runner whose children the test finishes by hand, one per start. */
function children(options: ConstructorParameters<typeof JobRunner>[0] = {}) {
  const made: ReturnType<typeof fakeChild>[] = [];
  const spawn = vi.fn<Spawner>(() => {
    const child = fakeChild();
    made.push(child);
    return Object.assign(child.child, { pid: 1000 + made.length });
  });
  return { runner: new JobRunner({ spawn, ...options }), spawn, made };
}

describe('JobRunner', () => {
  it('runs the CLI with this Node and reports the result status once it ends', async () => {
    const { child, finish } = fakeChild();
    const spawn = vi.fn(() => child);
    const done = vi.fn(async () => undefined);
    const runner = new JobRunner({ spawn });
    const job = runner.start(A, ['resume', 'x'], done);
    expect(spawn).toHaveBeenCalledWith(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, 'resume', 'x']);
    expect(job).toEqual({ id: RUN_ID, appId: A, kind: 'resume', state: 'running', queuedAt: AT, startedAt: AT });
    expect(runner.busy).toBe(true);
    expect(runner.list()).toEqual([job]);
    expect(runner.find(A)).toBe(job);
    expect(runner.find(job.id)).toBe(job);
    child.stdout.write('progress\n');
    finish(0, '{"status":"review","appId":"x"}\n');
    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce(), { timeout: 10_000 });
    expect(runner.current).toEqual({ id: RUN_ID, appId: A, kind: 'resume', state: 'finished', exitCode: 0, status: 'review', queuedAt: AT, startedAt: AT });
    expect(runner.busy).toBe(false);
    expect(runner.list()).toEqual([]);
    expect(runner.find(A)).toBeUndefined();
  });

  it('reports a failure without a status when the output is not a result', () => {
    const { child, finish } = fakeChild();
    const runner = new JobRunner({ command: 'node', prefix: [], spawn: () => child });
    runner.start('a', []);
    finish(null, 'not json');
    expect(runner.current).toMatchObject({ appId: 'a', state: 'finished', exitCode: 1 });
    expect(runner.current).not.toHaveProperty('status');
  });

  it('ignores a status or step that is not a string', () => {
    const { child, finish } = fakeChild();
    const runner = new JobRunner({ spawn: () => child });
    runner.start('a', []);
    finish(1, '{"status":3,"step":4}\n');
    expect(runner.current).toEqual({ id: RUN_ID, appId: 'a', kind: 'resume', state: 'finished', exitCode: 1, queuedAt: AT, startedAt: AT });
  });

  it('keeps the tail of a long output, where the result line is', () => {
    const { child, finish } = fakeChild();
    const runner = new JobRunner({ spawn: () => child });
    runner.start('a', []);
    child.stdout.write('{"status":"early"}\n');
    child.stdout.write(`${'x'.repeat(70 * 1024)}\n`);
    finish(0, '{"status":"review"}\n');
    expect(runner.current).toMatchObject({ state: 'finished', exitCode: 0, status: 'review' });
  });

  it('stops every run and waits for its cleanup; stopping when idle does nothing', async () => {
    const { child } = fakeChild();
    await new JobRunner({ spawn: () => child }).stop();
    const { runner, made } = children({ limit: 1 });
    const done = vi.fn(async () => undefined);
    const queuedDone = vi.fn(async () => undefined);
    runner.start('a', [], done);
    const queued = runner.start('b', [], queuedDone);
    expect(queued.state).toBe('queued');
    await runner.stop();
    expect(made[0]!.child.kill).toHaveBeenCalledWith('SIGTERM');
    expect(done).toHaveBeenCalledOnce();
    expect(queuedDone).toHaveBeenCalledOnce();
    expect(runner.find('a')).toBeUndefined();
    expect(queued.state).toBe('cancelled');
    // A portal that is closing starts nothing more, not even what was queued.
    expect(made).toHaveLength(1);
    await runner.stop();
    expect(made[0]!.child.kill).toHaveBeenCalledOnce();
    expect(() => runner.start('c', [])).toThrow('The portal is closing');
    expect(runner.current?.appId).toBe('b');
  });

  it('finishes once when the process cannot start, and survives a failing cleanup', async () => {
    const child = Object.assign(new EventEmitter(), { stdout: null, kill: () => true });
    const done = vi.fn(async () => { throw new Error('cleanup'); });
    const runner = new JobRunner({ spawn: () => child });
    runner.start('a', [], done);
    child.emit('error', new Error('ENOENT'));
    child.emit('close', 0);
    expect(runner.current).toMatchObject({ state: 'finished', exitCode: 1 });
    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce(), { timeout: 10_000 });
  });

  it('finishes when spawning throws', () => {
    const runner = new JobRunner({ spawn: () => { throw new Error('EAGAIN'); } });
    expect(runner.start('a', [])).toMatchObject({ appId: 'a', state: 'finished', exitCode: 1 });
  });

  it('spawns a real process by default', async () => {
    const runner = new JobRunner({ prefix: ['-e', 'console.log(JSON.stringify({ status: "review" }))'] });
    runner.start('a', []);
    await vi.waitFor(() => expect(runner.current).toMatchObject({ state: 'finished', exitCode: 0, status: 'review' }), { timeout: 10_000 });
  });
});

describe('several runs at once [SRI-126]', () => {
  it('runs up to its limit (3 by default) and queues the rest with their place', async () => {
    expect(DEFAULT_LIMIT).toBe(3);
    const { runner, made } = children();
    const jobs = ['a', 'b', 'c', 'd', 'e'].map((id) => runner.start(null, [id], undefined, 'apply', 'dry-run', { host: `${id}.test`, role: 'ic' }));
    expect(jobs.map((job) => job.state)).toEqual(['running', 'running', 'running', 'queued', 'queued']);
    expect(jobs[3]).toMatchObject({ position: 1, waitingFor: [], role: 'ic', host: 'd.test' });
    expect(jobs[4]).toMatchObject({ position: 2 });
    expect(runner.list()).toHaveLength(5);
    made[1]!.finish(0, '{"status":"needs-input"}\n');
    await vi.waitFor(() => expect(jobs[3]!.state).toBe('running'));
    expect(jobs[3]).not.toHaveProperty('position');
    expect(jobs[4]).toMatchObject({ state: 'queued', position: 1 });
  });

  it('frees the slot of a run that stops at review, which keeps its window and its host', async () => {
    const { runner, made } = children({ limit: 1 });
    const first = runner.start(null, [], undefined, 'apply', 'dry-run', { host: 'ats.test' });
    const sameHost = runner.start(null, [], undefined, 'apply', 'dry-run', { host: 'ats.test' });
    const other = runner.start(null, [], undefined, 'apply', 'dry-run', { host: 'other.test' });
    expect([first.state, sameHost.state, other.state]).toEqual(['running', 'queued', 'queued']);
    expect(sameHost.waitingFor).toEqual([first.id]);
    // The result line, while the process keeps the window open.
    made[0]!.child.stdout.write('{"status":"review","step":"fill"}\n');
    expect(first.state).toBe('running');
    made[0]!.child.stdout.write(REVIEW);
    expect(first).toMatchObject({ state: 'at-review', appId: A, status: 'review', step: 'review', window: true });
    expect(other.state).toBe('running');
    expect(sameHost).toMatchObject({ state: 'queued', position: 1, waitingFor: [first.id] });
    // A second result line changes nothing.
    made[0]!.child.stdout.write(REVIEW);
    // Closing the window ends the run; the same host's run goes next.
    made[1]!.finish(0);
    made[0]!.finish(0);
    await vi.waitFor(() => expect(sameHost.state).toBe('running'));
    expect(first).toMatchObject({ state: 'finished', exitCode: 0 });
    expect(first).not.toHaveProperty('window');
  });

  it('never takes a headless run for one waiting at review: it ends once it has printed its result', () => {
    const { runner, made } = children();
    const job = runner.start(null, ['--headless']);
    made[0]!.child.stdout.write(REVIEW);
    expect(job.state).toBe('running');
    made[0]!.finish(0);
    expect(job).toMatchObject({ state: 'finished', status: 'review', appId: A });
  });

  it('runs one real application at a time', () => {
    const { runner } = children();
    const real = runner.start(null, [], undefined, 'apply', 'live', { host: 'a.test' });
    const second = runner.start(null, [], undefined, 'apply', 'live', { host: 'b.test' });
    const dry = runner.start(null, [], undefined, 'apply', 'dry-run', { host: 'c.test' });
    expect([real.state, second.state, dry.state]).toEqual(['running', 'queued', 'running']);
    expect(second.waitingFor).toEqual([real.id]);
  });

  it('refuses an application that is already queued or going, naming its run', () => {
    const { runner } = children();
    const job = runner.start(A, []);
    expect(() => runner.start(A, [])).toThrow(expect.objectContaining({
      status: 409, message: 'This application is already running or queued', details: { runs: [job] },
    }));
  });

  it('puts a run whose host lock was taken back in the queue, behind the runs going', async () => {
    const { runner, made } = children();
    const done = vi.fn(async () => undefined);
    const embedded = runner.start(null, [], undefined, 'apply', 'dry-run', { host: 'company.test' });
    const other = runner.start(null, ['x'], done, 'apply', 'dry-run', { host: 'careers.test' });
    made[1]!.finish(1, '{"status":"error","step":"lock"}\n');
    expect(other).toMatchObject({ state: 'queued', position: 1, waitingFor: [embedded.id] });
    expect(other).not.toHaveProperty('startedAt');
    expect(done).not.toHaveBeenCalled();
    made[0]!.finish(0);
    await vi.waitFor(() => expect(other.state).toBe('running'));
    expect(made).toHaveLength(3);
    // With nothing of the portal's going, another process holds the lock: that is the run's result.
    made[2]!.finish(1, '{"status":"error","step":"lock"}\n');
    expect(other).toMatchObject({ state: 'finished', status: 'error' });
    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
  });

  it('keeps only the last few ended runs', async () => {
    const { runner, made } = children({ limit: 20 });
    for (let n = 0; n < 15; n += 1) runner.start(null, []);
    for (const child of made) child.finish(0);
    await vi.waitFor(() => expect(runner.list()).toEqual([]));
    await vi.waitFor(() => expect((runner as unknown as { runs: unknown[] }).runs).toHaveLength(10));
  });
});

describe('cancel [SRI-126]', () => {
  it('drops a queued run, cleaning up, without recording anything', async () => {
    const { runner, made } = children({ limit: 1 });
    const cancelled = vi.fn(async () => undefined);
    runner.attach({ cancelled });
    runner.start(A, []);
    const done = vi.fn(async () => undefined);
    const queued = runner.start('b'.repeat(64), [], done);
    expect(runner.cancel(queued.id)).toBe(queued);
    expect(queued.state).toBe('cancelled');
    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
    expect(cancelled).not.toHaveBeenCalled();
    expect(made).toHaveLength(1);
    expect(runner.cancel(queued.id)).toBeUndefined();
    expect(runner.cancel('nothing')).toBeUndefined();
    // A failing cleanup of a dropped run, cancelled or stopped with the portal, is survived.
    const failing = vi.fn(async () => { throw new Error('cleanup'); });
    runner.cancel(runner.start('c'.repeat(64), [], failing).id);
    runner.start('d'.repeat(64), [], failing);
    await runner.stop();
    expect(failing).toHaveBeenCalledTimes(2);
  });

  it('stops a going run with SIGTERM, records it cancelled once it has ended, and starts the next', async () => {
    const { runner, made } = children({ limit: 1 });
    const order: string[] = [];
    runner.attach({ cancelled: vi.fn(async (appId: string) => { order.push(`cancelled ${appId.slice(0, 1)}`); }) });
    const job = runner.start(A, [], async () => { order.push('done'); });
    const next = runner.start(null, []);
    expect(runner.cancel(A)).toBe(job);
    expect(job).toMatchObject({ state: 'running', stopping: true });
    // Asking twice signals once.
    runner.cancel(job.id);
    expect(made[0]!.child.kill).toHaveBeenCalledTimes(1);
    expect(made[0]!.child.kill).toHaveBeenCalledWith('SIGTERM');
    await vi.waitFor(() => expect(next.state).toBe('running'));
    expect(job.state).toBe('cancelled');
    expect(job).not.toHaveProperty('stopping');
    expect(order).toEqual(['cancelled a', 'done']);
  });

  it('cancels a run at review, and survives a failing record', async () => {
    const { runner, made } = children();
    const done = vi.fn(async () => undefined);
    runner.attach({ cancelled: async () => { throw new Error('disk full'); } });
    const job = runner.start(null, [], done, 'apply');
    made[0]!.child.stdout.write(REVIEW);
    expect(runner.cancel(A)).toBe(job);
    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
    expect(job.state).toBe('cancelled');
  });

  it('keeps the application ID a run was started for when its result names one', () => {
    const { runner, made } = children();
    const job = runner.start('b'.repeat(64), []);
    made[0]!.child.stdout.write(REVIEW);
    expect(job).toMatchObject({ state: 'at-review', appId: 'b'.repeat(64) });
    const unnamed = runner.start(null, []);
    made[1]!.child.stdout.write('{"status":"review","step":"review"}\n');
    expect(unnamed).toMatchObject({ state: 'at-review', appId: null });
  });

  it('cancels a new application that never named itself without recording it, and without hooks', async () => {
    const { runner } = children();
    const job = runner.start(null, [], undefined, 'apply');
    runner.cancel(job.id);
    await vi.waitFor(() => expect(job.state).toBe('cancelled'));
    expect(job.appId).toBeNull();
  });

  it('kills a run that does not end on SIGTERM', async () => {
    let runner: JobRunner | undefined;
    vi.useFakeTimers();
    try {
      const { child, finish } = fakeChild();
      child.kill.mockImplementation((signal?: NodeJS.Signals) => { if (signal === 'SIGKILL') finish(null); return true; });
      runner = new JobRunner({ spawn: () => child, killAfterMs: 50 });
      runner.start(A, []);
      runner.cancel(A);
      expect(child.kill).toHaveBeenCalledWith('SIGTERM');
      vi.advanceTimersByTime(60);
      expect(child.kill).toHaveBeenLastCalledWith('SIGKILL');
    } finally {
      vi.useRealTimers();
    }
    await vi.waitFor(() => expect(runner!.current?.state).toBe('cancelled'));
  });
});

describe('where a run stands [SRI-126]', () => {
  it('fills in a going run from the stored state, and opens its window once it can', async () => {
    const { runner, made } = children();
    const job = runner.start(null, [], undefined, 'apply', 'dry-run', { host: 'company.test' });
    const queued = runner.start(A, []);
    runner.limit = 1;
    await runner.refresh();
    const observe = vi.fn(async (_job: unknown, pid: number | undefined) =>
      ({ appId: A, step: 'fill', company: 'Acme', ats: 'greenhouse', host: 'boards.ats.test', ...(pid === 1001 && { window: true as const }) }));
    runner.attach({ observe });
    expect(runner.focus(job.id)).toBe(false);
    await runner.refresh();
    expect(observe).toHaveBeenCalledTimes(2);
    expect(job).toMatchObject({ appId: A, step: 'fill', company: 'Acme', ats: 'greenhouse', host: 'boards.ats.test', window: true });
    expect(runner.pids()).toEqual(new Set([1001, 1002]));
    expect(queued.state).toBe('running');
    expect(runner.focus(job.id)).toBe(true);
    expect(made[0]!.child.kill).toHaveBeenCalledWith('SIGUSR2');
    // A run being cancelled has no window to open, and nothing opens for an unknown run.
    runner.cancel(job.id);
    expect(runner.focus(job.id)).toBe(false);
    expect(runner.focus('nothing')).toBe(false);
  });

  it('keeps a known application ID, and ignores a failed or late observation', async () => {
    const { runner, made } = children();
    const job = runner.start(A, []);
    const other = runner.start(null, []);
    let release!: () => void;
    const late = new Promise<void>((resolve) => { release = resolve; });
    runner.attach({
      observe: async (seen) => {
        if (seen.id === other.id) throw new Error('unreadable');
        await late;
        return { appId: 'b'.repeat(64), step: 'contact' };
      },
    });
    const refreshing = runner.refresh();
    release();
    await refreshing;
    expect(job).toMatchObject({ appId: A, step: 'contact' });
    expect(other).not.toHaveProperty('step');
    const again = runner.refresh();
    made[0]!.finish(0);
    await again;
    expect(job.state).toBe('finished');
    runner.attach({ observe: async () => undefined });
    await runner.refresh();
    expect(other).not.toHaveProperty('step');
    // Where a new application is, before anything names it.
    runner.attach({ observe: async () => ({ step: 'resolve' }) });
    await runner.refresh();
    expect(other).toMatchObject({ appId: null, step: 'resolve' });
  });
});
