import { acceptChanges, importLinkedIn, pruneImports, type Change } from '../../importer/index.ts';
import { ensureHome, resolveHomeRoot, type HomePaths } from '../../home/layout.ts';
import { profileStore } from '../../profile/index.ts';
import { createLineAsker, plain } from '../prompt.ts';
import type { CommandHandler, CommandIo, CommandOutcome } from './types.ts';

export interface ImportCommandDeps {
  home?: () => Promise<HomePaths>;
  now?: () => Date;
}

export const IMPORT_USAGE = 'import requires `linkedin <export.zip|folder>` or `prune`';

/** `apply import linkedin <export>` or `apply import prune`. */
export const validImportArgs = (args: string[]): boolean =>
  (args.length === 2 && args[0] === 'linkedin') || (args.length === 1 && args[0] === 'prune');

/** The change ids a `--accept` value names: `all`, or a comma-separated list that must all be in the proposal. */
function acceptedIds(value: string, changes: readonly Change[]): Set<string> {
  if (value === 'all') return new Set(changes.map(({ id }) => id));
  const ids = new Set(value.split(',').map((id) => id.trim()).filter(Boolean));
  const unknown = [...ids].filter((id) => !changes.some((change) => change.id === id));
  if (unknown.length || ids.size === 0) throw new Error('--accept takes `all` or ids from the proposed changes (apply import linkedin lists them)');
  return ids;
}

/** Asks about each change on the terminal: yes, no (leave it for the portal), all the rest, or stop. */
async function askEach(changes: readonly Change[], io: CommandIo): Promise<Set<string>> {
  const asker = createLineAsker(io);
  const ids = new Set<string>();
  try {
    for (const [index, change] of changes.entries()) {
      const answer = (await asker.ask(`${index + 1}. ${plain(change.label)}\n   Apply? [y]es / [n]o / [a]ll the rest / [q]uit: `))?.trim().toLowerCase();
      if (answer === 'a') {
        for (const rest of changes.slice(index)) ids.add(rest.id);
        break;
      }
      if (answer === 'y') ids.add(change.id);
      else if (answer === 'q' || answer === undefined) break;
    }
  } finally {
    asker.close();
  }
  return ids;
}

export function createImportCommand({ home = () => ensureHome(resolveHomeRoot()), now }: ImportCommandDeps = {}): CommandHandler {
  return async ({ args, options, profileSource, io }): Promise<CommandOutcome> => {
    const paths = await home();
    if (args[0] === 'prune') {
      const removed = await pruneImports(paths);
      return { kind: 'review', step: 'import-prune', message: `Removed ${removed} item(s) from ${paths.root}/imports. The export itself was never changed.` };
    }
    const { proposal, imported, copy } = await importLinkedIn({
      home: paths, profile: profileStore(profileSource), source: args[1]!, copy: options['copy'] === true, applications: options['no-applications'] !== true,
      ...(now && { now }),
    });
    const { changes } = proposal;
    const accept = options['accept'];
    // Check the request before anything is written.
    const requested = typeof accept === 'string' ? acceptedIds(accept, changes) : undefined;
    if (changes.length && !requested) {
      io.output.write(`Proposed profile changes:\n${changes.map((change, index) => `${index + 1}. [${change.id}] ${plain(change.label)}\n`).join('')}`);
    }
    const ids = requested ?? (io.isTTY && changes.length ? await askEach(changes, io) : new Set<string>());
    const { applied, stale } = ids.size ? await acceptChanges(paths, profileStore(profileSource), ids) : { applied: [], stale: [] };
    const waiting = changes.filter(({ id }) => !ids.has(id));
    const { found, missing } = proposal.files;
    return {
      kind: 'review', step: 'import-linkedin',
      imported: {
        files: proposal.files, applications: proposal.applications,
        changes: waiting.map(({ id, section, op, label }) => ({ id, section, op, label })),
        applied: applied.map(({ id }) => id), stale: stale.map(({ id }) => id), ...(copy && { copy }),
      },
      message: [
        `LinkedIn export: read ${found.length} file(s)${missing.length ? ` (not in this export: ${missing.join(', ')})` : ''}.`,
        `Applications: ${imported.added} added as applied elsewhere, ${imported.duplicates} already tracked.`,
        `Profile: ${changes.length} change(s) proposed, ${applied.length} applied${stale.length ? `, ${stale.length} skipped because the profile changed since` : ''}.`,
        ...(waiting.length ? [`${waiting.length} change(s) wait for you: review them on the Profile page of \`apply portal\`, or run again with --accept.`] : []),
        ...(copy ? [`A private copy of the export is in imports/${copy}; remove it with \`apply import prune\`.`] : []),
      ].join('\n'),
    };
  };
}

export const importCommand = createImportCommand();
