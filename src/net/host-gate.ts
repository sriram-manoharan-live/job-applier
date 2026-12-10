import { systemClock, type Clock } from "./clock.ts";

export const DEFAULT_MIN_INTERVAL_MS = 2000;

export interface HostGate {
  /** Runs tasks for one host one at a time, their starts at least the minimum interval apart. */
  run<T>(host: string, task: () => Promise<T>): Promise<T>;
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

  const run = <T>(host: string, task: () => Promise<T>): Promise<T> => {
    const start = async (): Promise<T> => {
      const wait = (notBefore.get(host) ?? 0) - clock.now();
      if (wait > 0) await clock.sleep(wait);
      defer(host, minIntervalMs);
      return task();
    };
    const result = (tails.get(host) ?? Promise.resolve()).then(start);
    // The tail swallows failures so one rejected task does not poison the queue.
    tails.set(
      host,
      result.catch(() => undefined),
    );
    return result;
  };

  return { run, defer };
}
