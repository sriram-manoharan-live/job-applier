import { ensureHome, resolveHomeRoot, type HomePaths } from '../../home/layout.ts';
import { ApplicationStore } from '../../state/index.ts';
import type { CommandHandler } from './types.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface PruneDeps {
  home?: () => Promise<HomePaths>;
  now?: () => Date;
}

/** `--older-than`: a positive number of days, optionally followed by `d`. */
export function parseOlderThan(value: string | undefined): number | undefined {
  if (value === undefined || !/^\d+(?:\.\d+)?d?$/.test(value)) return undefined;
  const days = Number.parseFloat(value);
  return days > 0 ? days : undefined;
}

/** R-retention: finished applications older than the cutoff lose their state and screenshots; logs stay. */
export function createPruneCommand({ home = () => ensureHome(resolveHomeRoot()), now = () => new Date() }: PruneDeps = {}): CommandHandler {
  return async (context) => {
    // `main` has already checked it with the same parser.
    const days = parseOlderThan(String(context.options['older-than']))!;
    const removed = await new ApplicationStore(await home()).prune(new Date(now().getTime() - days * DAY_MS));
    return {
      kind: 'review', step: 'prune', pruned: removed,
      message: `Removed ${removed.length} finished application(s) older than ${days} day(s). The audit log is kept.`,
    };
  };
}

export const pruneCommand = createPruneCommand();
