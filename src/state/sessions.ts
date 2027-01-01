import { setTimeout as sleep } from 'node:timers/promises';
import { hostLockHolder } from './locks.ts';
import type { ApplicationState } from './schema.ts';
import type { ApplicationStore } from './store.ts';

/** How a run ended without finishing (SRI-126): stopped by the candidate, or its process went away. */
export type Stopped = 'cancelled' | 'interrupted';

/** A run that has not ended: its session is open and the application was not sent. */
const unended = (state: ApplicationState): boolean => state.session !== undefined && state.session.endedAt === undefined && !state.finished;

const hostOf = (state: ApplicationState): string => new URL(state.target.applyUrl).hostname;

/** Whether the run's own process holds its host's run lock: `strict` also refuses a holder that has not said who it is. */
async function holds(state: ApplicationState, strict: boolean): Promise<boolean> {
  const holder = await hostLockHolder(hostOf(state));
  return holder.held && (holder.pid === undefined ? !strict : holder.pid === state.session!.pid);
}

/**
 * Whether the run that last drove this application is still going. The kernel's run lock decides, not the pid alone: a
 * process that died holds no lock, and a pid reused by another program does not hold it either.
 */
export const runIsLive = async (state: ApplicationState): Promise<boolean> => unended(state) && holds(state, false);

/** Every run that has not ended: those still going, and the stale ones whose process is gone. */
export async function openRuns(store: ApplicationStore): Promise<{ live: ApplicationState[]; stale: ApplicationState[] }> {
  const live: ApplicationState[] = [];
  const stale: ApplicationState[] = [];
  for (const { state } of await store.list()) {
    if (!state || !unended(state)) continue;
    (await holds(state, false) ? live : stale).push(state);
  }
  return { live, stale };
}

/**
 * Records that a run ended without finishing: the result, at the step it had reached, with its session closed, so the
 * submission gate never trusts it again. Nothing is sent. The application can be resumed or started again later; a
 * sent (finished) application is left as it is.
 */
export async function recordStop(store: ApplicationStore, appId: string, status: Stopped, now = new Date()): Promise<ApplicationState | undefined> {
  const state = await store.load(appId);
  if (!state || state.finished) return undefined;
  const session = state.session && state.session.endedAt === undefined ? { ...state.session, endedAt: now.toISOString() } : state.session;
  return store.update(appId, { lastResult: { status, step: state.currentStep }, ...(session && { session }) });
}

/**
 * Marks every stale run `interrupted` (resumable), so nothing counts it as running; `track` records each in the tracker.
 * Resolves with the applications it marked.
 */
export async function recoverStale(store: ApplicationStore, track: (state: ApplicationState) => Promise<unknown>): Promise<string[]> {
  const marked: string[] = [];
  for (const state of (await openRuns(store)).stale) {
    const stopped = await recordStop(store, state.appId, 'interrupted');
    if (!stopped) continue;
    await track(stopped);
    marked.push(state.appId);
  }
  return marked;
}

export interface StopDeps {
  kill: (pid: number, signal: NodeJS.Signals) => void;
  /** How long the run has to close its window after SIGTERM, before SIGKILL. */
  graceMs: number;
  pollMs: number;
}

const defaultStop: StopDeps = { kill: (pid, signal) => { process.kill(pid, signal); }, graceMs: 15_000, pollMs: 200 };

/**
 * Stops a run another process drives: SIGTERM, which closes its browser and releases its locks (the engine's interrupt),
 * then SIGKILL if it has not let go of its lock in time. Only a process that holds the run's lock and says it is the
 * run's own is signalled. Resolves with whether the run has stopped; the caller records it.
 */
export async function stopRun(state: ApplicationState, deps: Partial<StopDeps> = {}): Promise<boolean> {
  const { kill, graceMs, pollMs } = { ...defaultStop, ...deps };
  if (!unended(state) || !await holds(state, true)) return false;
  const pid = state.session!.pid;
  const released = async (ms: number) => {
    for (const end = Date.now() + ms; ;) {
      if (!await holds(state, false)) return true;
      if (Date.now() >= end) return false;
      await sleep(pollMs);
    }
  };
  const signal = (name: NodeJS.Signals) => { try { kill(pid, name); } catch { /* it has just exited */ } };
  signal('SIGTERM');
  if (await released(graceMs)) return true;
  signal('SIGKILL');
  return released(graceMs);
}
