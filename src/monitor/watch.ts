import { setTimeout as delay } from 'node:timers/promises';

export interface WatchOptions<T> {
  /** One pass. */
  pass: () => Promise<T>;
  intervalMs: number;
  /** Stops the loop; a wait in progress ends at once. */
  signal: AbortSignal;
  onPass: (result: T) => void;
  onError: (error: unknown) => void;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** Waits `ms`, or less when the signal aborts; never rejects. */
export const sleepUnlessAborted = (ms: number, signal: AbortSignal): Promise<void> =>
  delay(ms, undefined, { signal }).catch(() => undefined);

/**
 * `apply mail watch`: a pass at once, then one every interval until stopped. A failing pass is reported and the
 * loop carries on (the next pass retries what it missed). Resolves with the number of passes run.
 */
export async function watchMail<T>({ pass, intervalMs, signal, onPass, onError, sleep = sleepUnlessAborted }: WatchOptions<T>): Promise<number> {
  let passes = 0;
  while (!signal.aborted) {
    try {
      const result = await pass();
      passes += 1;
      onPass(result);
    } catch (error) {
      if (signal.aborted) break;
      passes += 1;
      onError(error);
    }
    await sleep(intervalMs, signal);
  }
  return passes;
}

/** An AbortSignal that fires on Ctrl-C or SIGTERM; `release` removes the handlers. */
export function stopOnSignals(target: Pick<NodeJS.Process, 'once' | 'off'> = process): { signal: AbortSignal; release: () => void } {
  const controller = new AbortController();
  const stop = () => controller.abort();
  target.once('SIGINT', stop);
  target.once('SIGTERM', stop);
  return {
    signal: controller.signal,
    release: () => {
      target.off('SIGINT', stop);
      target.off('SIGTERM', stop);
    },
  };
}
