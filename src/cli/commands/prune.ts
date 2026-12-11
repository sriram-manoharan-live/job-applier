import { ensureHome, resolveHomeRoot, type HomePaths } from '../../home/layout.ts';
import { ApplicationStore } from '../../state/index.ts';
import type { CommandHandler } from './types.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface PruneDeps {
  home?: () => Promise<HomePaths>;
  now?: () => Date;
}

/** R-retention: finished applications older than the cutoff lose their state and screenshots; logs stay. */
export function createPruneCommand({ home = () => ensureHome(resolveHomeRoot()), now = () => new Date() }: PruneDeps = {}): CommandHandler {
  return async (context) => {
    // `main` has already checked the shape: a number of days, optionally followed by `d`.
    const days = Number.parseFloat(String(context.options['older-than']));
    const removed = await new ApplicationStore(await home()).prune(new Date(now().getTime() - days * DAY_MS));
    return {
      kind: 'review', step: 'prune', pruned: removed,
      message: `Removed ${removed.length} finished application(s) older than ${days} day(s). The audit log is kept.`,
    };
  };
}

export const pruneCommand = createPruneCommand();
