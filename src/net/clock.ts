export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

// Global setTimeout (not node:timers/promises) so fake timers in tests drive it.
export const systemClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};
