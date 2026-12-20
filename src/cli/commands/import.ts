import path from 'node:path';
import { loadConfig, type LlmSettings } from '../../config/config.ts';
import { acceptChanges, importLinkedIn, pruneImports, type Change, type ImportSource, type Proposal } from '../../importer/index.ts';
import { ensureHome, resolveHomeRoot, type HomePaths } from '../../home/layout.ts';
import { createProvider, LLM_PROVIDERS, type LlmProvider } from '../../llm/index.ts';
import { inspectSource, missingSections, profileStore, type ProfileSource } from '../../profile/index.ts';
import { defaultResumePath, importResume } from '../../resume/index.ts';
import { createLineAsker, plain } from '../prompt.ts';
import { noRoleMessage } from './setup.ts';
import type { CommandHandler, CommandIo, CommandOutcome } from './types.ts';

export interface ImportCommandDeps {
  home?: () => Promise<HomePaths>;
  now?: () => Date;
  /** The model provider for `import resume`; by default the one the config (or `--provider`) names. */
  provider?: (settings: LlmSettings) => LlmProvider;
}

export const IMPORT_USAGE = 'import requires `linkedin <export.zip|folder>`, `resume [resume.pdf]` or `prune`';

/** `apply import linkedin <export>`, `apply import resume [resume.pdf]` or `apply import prune`. */
export const validImportArgs = (args: string[]): boolean =>
  (args.length === 2 && args[0] === 'linkedin') || (args.length === 1 && args[0] === 'prune')
  || (args[0] === 'resume' && args.length <= 2);

export const isLlmProvider = (value: string): boolean => (LLM_PROVIDERS as readonly string[]).includes(value);

/** The change ids a `--accept` value names: `all`, or a comma-separated list that must all be in the proposal. */
function acceptedIds(value: string, changes: readonly Change[]): Set<string> {
  if (value === 'all') return new Set(changes.map(({ id }) => id));
  const ids = new Set(value.split(',').map((id) => id.trim()).filter(Boolean));
  const unknown = [...ids].filter((id) => !changes.some((change) => change.id === id));
  if (unknown.length || ids.size === 0) throw new Error('--accept takes `all` or ids from the proposed changes (the proposed changes are listed above)');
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

/** Lists, asks about and applies the proposal's changes, and reports what is left for the portal. */
async function review(
  { paths, store, source, proposal, options, io }: {
    paths: HomePaths; store: ReturnType<typeof profileStore>; source: ImportSource; proposal: Proposal; options: Record<string, string | boolean | undefined>; io: CommandIo;
  },
): Promise<{ applied: Change[]; stale: Change[]; waiting: Change[] }> {
  const { changes } = proposal;
  const accept = options['accept'];
  // Check the request before anything is written.
  const requested = typeof accept === 'string' ? acceptedIds(accept, changes) : undefined;
  if (changes.length && !requested) {
    io.output.write(`Proposed profile changes:\n${changes.map((change, index) => `${index + 1}. [${change.id}] ${plain(change.label)}${change.quote ? `\n     from your resume: "${plain(change.quote)}"` : ''}\n`).join('')}`);
  }
  const ids = requested ?? (io.isTTY && changes.length ? await askEach(changes, io) : new Set<string>());
  const { applied, stale } = ids.size ? await acceptChanges(paths, store, ids, source) : { applied: [], stale: [] };
  return { applied, stale, waiting: changes.filter(({ id }) => !ids.has(id)) };
}

/** For an unfinished profile (first run): what is still missing after the import, or that it is now complete. */
async function progress(source: ProfileSource): Promise<string> {
  const state = await inspectSource(source);
  if (state.complete) return 'Your profile is complete: you can apply now.';
  return `Still to fill in before you can apply: ${missingSections(state.missing).join(', ')}. `
    + 'Work authorization and voluntary answers are never imported: give them on the Profile page of `apply portal`.';
}

export function createImportCommand({ home = () => ensureHome(resolveHomeRoot()), now, provider }: ImportCommandDeps = {}): CommandHandler {
  return async ({ args, options, profileSource, profileState, io }): Promise<CommandOutcome> => {
    const paths = await home();
    if (args[0] === 'prune') {
      const removed = await pruneImports(paths);
      return { kind: 'review', step: 'import-prune', message: `Removed ${removed} item(s) from ${paths.root}/imports. The export itself was never changed.` };
    }
    // An unfinished profile is fine (this is how it gets filled); a role that does not exist has nowhere to go.
    if (profileState?.kind === 'no-role' && profileSource.kind === 'role') {
      return { kind: 'error', step: `import-${args[0]}`, message: noRoleMessage(profileSource.role) };
    }
    const store = profileStore(profileSource);
    if (args[0] === 'resume') {
      const settings = { ...(await loadConfig(paths.root)).llm, ...(typeof options['provider'] === 'string' && { provider: options['provider'] as LlmSettings['provider'] }) };
      const model = (provider ?? ((chosen) => createProvider(chosen)))(settings);
      // The resume leaves this machine only here, on this command: say where it goes.
      io.output.write(`Sending your resume to ${model.label} to read it…\n`);
      const { proposal, dropped } = await importResume({
        home: paths, profile: store, path: path.resolve(args[1] ?? defaultResumePath(paths)), provider: model, ...(now && { now }),
      });
      const { applied, stale, waiting } = await review({ paths, store, source: 'resume', proposal, options, io });
      const left = Object.entries(dropped).filter(([, count]) => count > 0);
      const droppedCount = left.reduce((sum, [, count]) => sum + count, 0);
      return {
        kind: 'review', step: 'import-resume',
        imported: {
          files: proposal.files, ...(droppedCount && { dropped }),
          changes: waiting.map(({ id, section, op, label }) => ({ id, section, op, label })),
          applied: applied.map(({ id }) => id), stale: stale.map(({ id }) => id),
        },
        message: [
          `Resume: ${proposal.changes.length} profile change(s) proposed, ${applied.length} applied${stale.length ? `, ${stale.length} skipped because the profile changed since` : ''}.`,
          ...(droppedCount ? [`${droppedCount} value(s) were left out because the resume's own text does not back them (${left.map(([section, count]) => `${section}: ${count}`).join(', ')}).`] : []),
          ...(waiting.length ? [`${waiting.length} change(s) wait for you: review them on the Profile page of \`apply portal\`, or run again with --accept.`] : []),
          ...(profileState ? [await progress(profileSource)] : []),
        ].join('\n'),
      };
    }
    const { proposal, imported, copy } = await importLinkedIn({
      home: paths, profile: store, source: args[1]!, copy: options['copy'] === true, applications: options['no-applications'] !== true,
      ...(now && { now }),
    });
    const { applied, stale, waiting } = await review({ paths, store, source: 'linkedin', proposal, options, io });
    const { changes } = proposal;
    const { found, missing } = proposal.files;
    return {
      kind: 'review', step: 'import-linkedin',
      imported: {
        files: proposal.files, applications: proposal.applications!,
        changes: waiting.map(({ id, section, op, label }) => ({ id, section, op, label })),
        applied: applied.map(({ id }) => id), stale: stale.map(({ id }) => id), ...(copy && { copy }),
      },
      message: [
        `LinkedIn export: read ${found.length} file(s)${missing.length ? ` (not in this export: ${missing.join(', ')})` : ''}.`,
        `Applications: ${imported.added} added as applied elsewhere, ${imported.duplicates} already tracked.`,
        `Profile: ${changes.length} change(s) proposed, ${applied.length} applied${stale.length ? `, ${stale.length} skipped because the profile changed since` : ''}.`,
        ...(waiting.length ? [`${waiting.length} change(s) wait for you: review them on the Profile page of \`apply portal\`, or run again with --accept.`] : []),
        ...(copy ? [`A private copy of the export is in imports/${copy}; remove it with \`apply import prune\`.`] : []),
        ...(profileState ? [await progress(profileSource)] : []),
      ].join('\n'),
    };
  };
}

export const importCommand = createImportCommand();
