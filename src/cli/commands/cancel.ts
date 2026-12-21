import { ensureHome, resolveHomeRoot, type HomePaths } from '../../home/layout.ts';
import { ApplicationStore, recordStop, runIsLive, stopRun } from '../../state/index.ts';
import { Tracker } from '../../tracker/index.ts';
import type { CommandHandler } from './types.ts';

const APP_ID = /^[a-f0-9]{64}$/;

/**
 * `apply cancel <appId>` (SRI-126): stops the application's run, wherever it was started (a terminal or the portal).
 * Its browser closes and its locks are released; the run is recorded `cancelled` in its state and the tracker.
 * Nothing is submitted, and it can be resumed later.
 */
export function createCancelCommand(
  home: () => Promise<HomePaths> = () => ensureHome(resolveHomeRoot()),
  stop: typeof stopRun = stopRun,
): CommandHandler {
  return async (context) => {
    const paths = await home();
    const store = new ApplicationStore(paths);
    const [id = ''] = context.args;
    const state = APP_ID.test(id) ? await store.load(id) : undefined;
    if (!state) return { kind: 'error', step: 'cancel', message: 'No stored application has that ID' };
    const { appId } = state;
    if (!await runIsLive(state)) return { kind: 'error', appId, step: 'cancel', message: 'No run is going for that application: nothing to cancel.' };
    if (!await stop(state)) return { kind: 'error', appId, step: 'cancel', message: 'The run did not stop: close its window, or try again.' };
    const stopped = await recordStop(store, appId, 'cancelled');
    if (stopped) await new Tracker(paths, { applications: store }).recordOutcome(stopped, 'cli');
    return {
      kind: 'review', appId, step: 'cancel',
      message: `Cancelled ${appId.slice(0, 8)}: its window is closed and nothing was submitted. Start it again with \`apply resume ${appId}\`.`,
    };
  };
}

export const cancelCommand = createCancelCommand();
