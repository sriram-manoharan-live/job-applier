import { systemClock, type Clock } from "./clock.ts";

export const DEFAULT_MIN_INTERVAL_MS = 2000;

export interface HostGate {
  /**
   * Runs tasks for one host one at a time, their starts at least the minimum interval apart.
   * A task whose signal has aborted is dropped without using up a start.
   */
  run<T>(
    host: string,
    task: () => Promise<T>,
    signal?: AbortSignal,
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
    const until = clock.now() + ms;
    notBefore.set(host, Math.max(notBefore.get(host) ?? 0, until));
  };

  const run = <T>(
    host: string,
    task: () => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> => {
    const start = async (): Promise<T> => {
      signal?.throwIfAborted();
      const wait = (notBefore.get(host) ?? 0) - clock.now();
      if (wait > 0) await clock.sleep(wait);
      signal?.throwIfAborted();
      defer(host, minIntervalMs);
      return task();
    };
    const result = (tails.get(host) ?? Promise.resolve()).then(start);
    // The tail swallows failures so one rejected task does not poison the queue,
    // and drops the value so no Response is retained between requests.
    const done = (): void => undefined;
    tails.set(host, result.then(done, done));
    return result;
  };

  return { run, defer };
}
