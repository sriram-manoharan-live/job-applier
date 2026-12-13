import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { sleepUnlessAborted, stopOnSignals, watchMail } from '../../../src/monitor/watch.ts';

describe('watchMail', () => {
  it('runs a pass at once and then every interval until stopped, carrying on after a failing pass', async () => {
    const controller = new AbortController();
    const results = ['first', new Error('offline'), 'third'];
    const pass = vi.fn(async () => {
      const next = results.shift()!;
      if (next instanceof Error) throw next;
      return next;
    });
    const sleeps: number[] = [];
    const onPass = vi.fn();
    const onError = vi.fn();
    const passes = await watchMail({
      pass, intervalMs: 600_000, signal: controller.signal, onPass, onError,
      sleep: async (ms) => {
        sleeps.push(ms);
        if (sleeps.length === 3) controller.abort();
      },
    });
    expect(passes).toBe(3);
    expect(onPass.mock.calls).toEqual([['first'], ['third']]);
    expect(onError).toHaveBeenCalledWith(new Error('offline'));
    expect(sleeps).toEqual([600_000, 600_000, 600_000]);
  });

  it('ends without reporting a pass that failed because it was stopped', async () => {
    const controller = new AbortController();
    const onError = vi.fn();
    const passes = await watchMail({
      pass: async () => {
        controller.abort();
        throw new Error('aborted');
      },
      intervalMs: 1, signal: controller.signal, onPass: vi.fn(), onError,
    });
    expect(passes).toBe(0);
    expect(onError).not.toHaveBeenCalled();
  });

  it('sleeps until the interval or the abort, never rejecting', async () => {
    const controller = new AbortController();
    const started = Date.now();
    const waiting = sleepUnlessAborted(60_000, controller.signal);
    controller.abort();
    await expect(waiting).resolves.toBeUndefined();
    expect(Date.now() - started).toBeLessThan(1000);
    await expect(sleepUnlessAborted(1, new AbortController().signal)).resolves.toBeUndefined();
  });
});

describe('stopOnSignals', () => {
  it('aborts on SIGINT or SIGTERM and removes its handlers on release', () => {
    const target = new EventEmitter();
    const first = stopOnSignals(target as unknown as NodeJS.Process);
    target.emit('SIGTERM');
    expect(first.signal.aborted).toBe(true);
    first.release();
    const second = stopOnSignals(target as unknown as NodeJS.Process);
    target.emit('SIGINT');
    expect(second.signal.aborted).toBe(true);
    second.release();
    expect(target.listenerCount('SIGINT') + target.listenerCount('SIGTERM')).toBe(0);
    const own = stopOnSignals();
    expect(own.signal.aborted).toBe(false);
    own.release();
  });
});
