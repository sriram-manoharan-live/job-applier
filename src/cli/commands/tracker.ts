import { ensureHome, resolveHomeRoot, type HomePaths } from '../../home/layout.ts';
import { isStatus, STATUSES, Tracker, type TrackerEntry } from '../../tracker/index.ts';
import type { CommandHandler, CommandOutcome } from './types.ts';

export interface TrackerCommandDeps {
  home?: () => Promise<HomePaths>;
  now?: () => Date;
}

const ID_WIDTH = 12;

/** A note that the tracker had to be rebuilt, so the candidate knows manual marks may be missing. */
const withRecovery = (tracker: Tracker, message: string): string =>
  [tracker.recovered && `Note: ${tracker.recovered}`, message].filter(Boolean).join('\n');

function row(entry: TrackerEntry): string {
  return [entry.appId.slice(0, ID_WIDTH), entry.status.padEnd(17), entry.company, entry.title ?? '-', entry.updatedAt, ...(entry.role ? [`[${entry.role}]`] : [])].join('  ');
}

function timeline(entry: TrackerEntry): string {
  const events = entry.events.map(({ at, type, status, source, ref, note }) =>
    `  ${at}  ${type}  -> ${status}  [${source}]${ref ? ` ${ref}` : ''}${note ? `  "${note}"` : ''}`);
  return [
    `${entry.company}  ${entry.title ?? '(no title)'}  ${entry.status}`,
    `${entry.ats} ${entry.jobUrl ?? '(no job URL)'}`,
    `ID ${entry.appId}`,
    ...(entry.role ? [`Role ${entry.role}`] : []),
    'Timeline:',
    ...events,
  ].join('\n');
}

const summary = ({ appId, ats, company, title, jobUrl, status, role, createdAt, updatedAt }: TrackerEntry) =>
  ({ appId, ats, company, title, jobUrl, status, ...(role && { role }), createdAt, updatedAt });

function open({ home = () => ensureHome(resolveHomeRoot()), now }: TrackerCommandDeps) {
  return async () => new Tracker(await home(), now ? { now } : {});
}

/** `apply list [--status s]`: every tracked application, newest first. */
export function createListCommand(deps: TrackerCommandDeps = {}): CommandHandler {
  const tracker = open(deps);
  return async ({ options }): Promise<CommandOutcome> => {
    const status = options['status'];
    if (status !== undefined && !isStatus(status)) {
      throw new Error(`Unknown status "${String(status)}"; use one of: ${STATUSES.join(', ')}`);
    }
    const store = await tracker();
    const found = await store.list(status);
    return {
      kind: 'review', step: 'list', tracked: found.map(summary),
      message: withRecovery(store, found.map(row).join('\n') || 'No tracked applications.'),
    };
  };
}

/** `apply mark <appId> <status> [--note text]`: say where an application stands. */
export function createMarkCommand(deps: TrackerCommandDeps = {}): CommandHandler {
  const tracker = open(deps);
  return async ({ args, options }): Promise<CommandOutcome> => {
    const [id, status] = args as [string, string];
    const note = options['note'];
    const store = await tracker();
    const entry = await store.mark(id, status, typeof note === 'string' ? { note } : {});
    return {
      kind: 'review', step: 'mark', appId: entry.appId, trackedApplication: entry,
      message: withRecovery(store, `${entry.appId.slice(0, ID_WIDTH)} is now ${entry.status}.`),
    };
  };
}

/** `apply show <appId>`: one application with its timeline. */
export function createShowCommand(deps: TrackerCommandDeps = {}): CommandHandler {
  const tracker = open(deps);
  return async ({ args }): Promise<CommandOutcome> => {
    const store = await tracker();
    const entry = await store.get(args[0]!);
    return { kind: 'review', step: 'show', appId: entry.appId, trackedApplication: entry, message: withRecovery(store, timeline(entry)) };
  };
}

export const listCommand = createListCommand();
export const markCommand = createMarkCommand();
export const showCommand = createShowCommand();
