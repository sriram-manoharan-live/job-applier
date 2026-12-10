import { systemClock, type Clock } from "./clock.ts";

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
  /** Reject with `HostHeldError` rather than wait longer than this for the host. */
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
  minIntervalMs?: number;
  clock?: Clock;
}

export function createHostGate(options: HostGateOptions = {}): HostGate {
  const { minIntervalMs = DEFAULT_MIN_INTERVAL_MS, clock = systemClock } =
    options;
  const tails = new Map<string, Promise<unknown>>();
  const notBefore = new Map<string, number>();

  const defer = (host: string, ms: number): void => {
    const now = clock.now();
    // Expired holds mean nothing; dropping them keeps the map to recently used hosts.
    for (const [key, until] of notBefore) {
      if (until <= now) notBefore.delete(key);
    }
    notBefore.set(host, Math.max(notBefore.get(host) ?? 0, now + ms));
  };

  const run = <T>(
    host: string,
    task: () => Promise<T>,
    { signal, maxWaitMs = Infinity }: RunOptions = {},
  ): Promise<T> => {
    const start = async (): Promise<T> => {
      signal?.throwIfAborted();
      const wait = (notBefore.get(host) ?? 0) - clock.now();
      if (wait > maxWaitMs) throw new HostHeldError(host, wait);
      if (wait > 0) await clock.sleep(wait, signal);
      signal?.throwIfAborted();
      defer(host, minIntervalMs);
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
    return result;
  };

  return { run, defer };
}
