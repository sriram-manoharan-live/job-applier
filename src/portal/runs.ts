/**
 * The portal's "Running now" (SRI-126): every run that is queued, filling or waiting at review, with Cancel and Open
 * window. Runs the portal started come from its runner; runs another process drives (a terminal, an earlier portal)
 * come from their stored session, while their process holds the run lock. Cancelling never submits anything.
 */
import { openRuns, recordStop, runIsLive, stopRun, type ApplicationState, type ApplicationStore } from '../state/index.ts';
import type { Tracker } from '../tracker/index.ts';
import type { Handler } from './api.ts';
import { HttpError } from './http.ts';
import type { Job, JobRunner, Observation, RunnerHooks } from './jobs.ts';

/** A run another process drives: shown, and cancellable, but its window is that process's own. */
export interface OutsideRun {
  id: string;
  appId: string;
  kind: 'outside';
  mode: ApplicationState['mode'];
  state: 'running' | 'at-review';
  role?: string;
  ats: string;
  company?: string;
  title?: string;
  step: string;
  startedAt: string;
}

export type RunView = Job | OutsideRun;

const hostOf = (state: ApplicationState): string => new URL(state.target.applyUrl).hostname;

/** Who a tracked application is for, when the tracker knows it. */
async function label(tracker: Tracker, appId: string): Promise<Pick<OutsideRun, 'company' | 'title'>> {
  const entry = await tracker.get(appId).catch(() => undefined);
  return entry ? { company: entry.company, ...(entry.title && { title: entry.title }) } : {};
}

/** The runner's hooks: what the stored state says about a run, and the record of a cancelled one. */
export function runnerHooks(store: ApplicationStore, tracker: Tracker): RunnerHooks {
  return {
    observe: async (job, pid): Promise<Observation | undefined> => {
      let state = job.appId ? await store.load(job.appId).catch(() => undefined) : undefined;
      // A new application: the state whose open session is the run's own process.
      if (!state && pid !== undefined) {
        state = (await store.list()).map((found) => found.state)
          .find((found) => found?.session?.pid === pid && found.session.endedAt === undefined);
      }
      if (!state) return undefined;
      // The child listens for Open window before it records its session, so a session of its own means it can.
      const own = pid !== undefined && state.session?.pid === pid && state.session.endedAt === undefined;
      return {
        appId: state.appId, ats: state.ats, step: state.currentStep, host: hostOf(state),
        ...await label(tracker, state.appId), ...(own && { window: true as const }),
      };
    },
    cancelled: async (appId) => {
      const stopped = await recordStop(store, appId, 'cancelled');
      if (stopped) await tracker.recordOutcome(stopped, 'portal');
    },
  };
}

export interface RunRouteDeps {
  runner: JobRunner;
  store: ApplicationStore;
  tracker: Tracker;
  /** How a run another process drives is stopped; tests pass a fake. */
  stop?: typeof stopRun;
}

/** Every open run: the portal's own first (in the order asked for), then those other processes drive. */
export async function listRuns({ runner, store, tracker }: RunRouteDeps): Promise<RunView[]> {
  await runner.refresh();
  const own = runner.list();
  const pids = runner.pids();
  const outside = await Promise.all((await openRuns(store)).live
    .filter((state) => !pids.has(state.session!.pid) && !own.some((job) => job.appId === state.appId))
    .map(async (state): Promise<OutsideRun> => ({
      id: state.appId, appId: state.appId, kind: 'outside', mode: state.mode,
      state: state.session!.reviewReachedAt ? 'at-review' : 'running',
      ...(state.role && { role: state.role }), ats: state.ats, ...await label(tracker, state.appId),
      step: state.currentStep, startedAt: state.session!.startedAt,
    })));
  return [...own, ...outside];
}

/** A refusal because of what is running, naming those runs so the page can offer Cancel there. */
export async function busyError(deps: RunRouteDeps, message: string): Promise<HttpError> {
  return new HttpError(409, message, { runs: await listRuns(deps) });
}

const APP_ID = /^[a-f0-9]{64}$/;

export function runRoutes(deps: RunRouteDeps): [string, string, Handler][] {
  const { runner, store, tracker } = deps;
  const stop = deps.stop ?? stopRun;
  return [
    ['GET', '/api/jobs', async () => ({ json: { runs: await listRuns(deps), limit: runner.limit } })],
    // One run the page follows, until it has ended (the last few that ended are kept).
    ['GET', '/api/jobs/:id', async ({ params }) => {
      await runner.refresh();
      const run = runner.get(params['id']!);
      if (!run) throw new HttpError(404, 'No such run');
      return { json: { run } };
    }],
    ['POST', '/api/jobs/:id/cancel', async ({ params }) => {
      const id = params['id']!;
      const job = runner.cancel(id);
      if (job) return { json: { run: job } };
      const state = APP_ID.test(id) ? await store.load(id).catch(() => undefined) : undefined;
      if (!state || !await runIsLive(state)) throw new HttpError(404, 'No run with that ID is going');
      if (!await stop(state)) throw new HttpError(409, 'The run did not stop; try again, or close its window');
      const stopped = await recordStop(store, state.appId, 'cancelled');
      if (stopped) await tracker.recordOutcome(stopped, 'portal');
      return { json: { run: { id, appId: state.appId, kind: 'outside', state: 'cancelled' } } };
    }],
    ['POST', '/api/jobs/:id/focus', async ({ params }) => {
      if (!runner.focus(params['id']!)) throw new HttpError(409, 'That run has no window to open yet');
      return { json: { focused: true } };
    }],
  ];
}
