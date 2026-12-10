import { MAX_TIMER_MS, systemClock, type Clock } from "./clock.ts";

export const DEFAULT_MIN_INTERVAL_MS = 2000;

/** Thrown instead of waiting when a host is held back for longer than the task allows. */
export class HostHeldError extends Error {
  readonly host: string;
  readonly waitMs: number;

  constructor(host: string, waitMs: number) {
    super(`${host} is held back for another ${waitMs}ms`);
    this.name = "HostHeldError";
    this.host = host;
    this.waitMs = waitMs;
  }
}

export interface RunOptions {
  /** Once aborted, the task is dropped (even mid-wait) without using up a start. */
  signal?: AbortSignal | undefined;
  /** Reject with `HostHeldError` rather than sit out a `defer` hold longer than this. */
  maxWaitMs?: number | undefined;
}

export interface HostGate {
  /** Runs tasks for one host one at a time, their starts at least the minimum interval apart. */
  run<T>(
    host: string,
    task: () => Promise<T>,
    options?: RunOptions,
  ): Promise<T>;
  /** Holds back the next task for this host for at least `ms` from now (backoff). */
  defer(host: string, ms: number): void;
}

export interface HostGateOptions {
  /** At least `DEFAULT_MIN_INTERVAL_MS`: callers can slow down, never speed up. */
  minIntervalMs?: number;
  clock?: Clock;
}

export function createHostGate(options: HostGateOptions = {}): HostGate {
  const { minIntervalMs = DEFAULT_MIN_INTERVAL_MS, clock = systemClock } =
    options;
  if (
    !Number.isFinite(minIntervalMs) ||
    minIntervalMs < DEFAULT_MIN_INTERVAL_MS
  ) {
    throw new Error(`Invalid minIntervalMs: ${String(minIntervalMs)}`);
  }
  const tails = new Map<string, Promise<unknown>>();
  // Kept apart so that ordinary spacing is never mistaken for a long backoff hold.
  const spacedUntil = new Map<string, number>();
  const heldUntil = new Map<string, number>();

  const extend = (map: Map<string, number>, host: string, ms: number): void => {
    const now = clock.now();
    // Expired entries mean nothing; dropping them keeps the map to recently used hosts.
    for (const [key, until] of map) {
      if (until <= now) map.delete(key);
    }
    map.set(host, Math.max(map.get(host) ?? 0, now + ms));
  };

  const defer = (host: string, ms: number): void => {
    extend(heldUntil, host, ms);
  };

  const run = <T>(
    host: string,
    task: () => Promise<T>,
    { signal, maxWaitMs = Infinity }: RunOptions = {},
  ): Promise<T> => {
    let started = false;
    const start = async (): Promise<T> => {
      signal?.throwIfAborted();
      const now = clock.now();
      const held = (heldUntil.get(host) ?? 0) - now;
      if (held > maxWaitMs) throw new HostHeldError(host, held);
      const wait = Math.max(held, (spacedUntil.get(host) ?? 0) - now);
      // In chunks, so a very long wait cannot overflow the timer and fire early.
      for (let left = wait; left > 0; left -= MAX_TIMER_MS) {
        await clock.sleep(Math.min(left, MAX_TIMER_MS), signal);
      }
      signal?.throwIfAborted();
      started = true;
      extend(spacedUntil, host, minIntervalMs);
      return task();
    };
    const result = (tails.get(host) ?? Promise.resolve()).then(start);
    // The tail swallows failures so one rejected task does not poison the queue, and drops
    // the value so no Response is retained. Once the queue is empty the tail is dropped too.
    const done = (): void => {
      if (tails.get(host) === tail) tails.delete(host);
    };
    const tail = result.then(done, done);
    tails.set(host, tail);
    if (!signal) return result;

    // A caller still queued behind another request hears about its abort at once; the
    // queued entry stays in place and is dropped when its turn comes.
    return new Promise<T>((resolve, reject) => {
      const onAbort = (): void => {
        if (!started) reject(signal.reason);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) onAbort();
      void result
        .then(resolve, reject)
        .then(() => signal.removeEventListener("abort", onAbort));
    });
  };

  return { run, defer };
}
