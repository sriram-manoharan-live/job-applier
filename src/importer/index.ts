import type { HomePaths } from '../home/layout.ts';
import type { ProfileStore } from '../profile/index.ts';
import { Tracker, type ImportedApplied } from '../tracker/index.ts';
import { applyChanges, proposeProfileDiff, type Change } from './diff.ts';
import { factsFromExport, parseExport, readExport } from './linkedin.ts';
import { copyExport, readProposal, saveProposal, settleChanges, type ImportSource, type Proposal } from './store.ts';

export { applyChanges, changeSchema, proposeProfileDiff, type Change } from './diff.ts';
export { ExportError } from './zip.ts';
export { importsDir, pruneImports, readProposal, saveProposal, settleChanges, SOURCES, type ImportSource, type Proposal } from './store.ts';

export interface ImportOptions {
  home: HomePaths;
  /** The profile the changes are proposed against. */
  profile: ProfileStore;
  /** The export, as a ZIP or an unzipped folder. */
  source: string;
  /** Keep a private copy of the export's CSV files under `imports/`. */
  copy?: boolean;
  /** Add the export's applications to the tracker (default). */
  applications?: boolean;
  now?: () => Date;
}

export interface ImportResult {
  proposal: Proposal;
  /** The applications added to the tracker and the ones it already had. */
  imported: ImportedApplied;
  /** The folder under `imports/` holding the copy, when one was made. */
  copy?: string;
}

/**
 * Reads the candidate's own LinkedIn export (R42). The applied jobs go on the board at once, as applied elsewhere;
 * the profile changes are only proposed, and wait in `imports/` until the candidate accepts them.
 */
export async function importLinkedIn(options: ImportOptions): Promise<ImportResult> {
  const { home, profile: store, source, now = () => new Date() } = options;
  const files = await readExport(source);
  const exported = parseExport(files);
  const imported = options.applications === false
    ? { added: 0, duplicates: 0 }
    : await new Tracker(home, { now }).importApplied(exported.applications);
  const proposal: Proposal = {
    source: 'linkedin',
    createdAt: now().toISOString(),
    changes: proposeProfileDiff(await store.read(), factsFromExport(exported)),
    files: exported.files,
    applications: { ...imported, savedJobs: exported.savedJobs.length },
  };
  const copy = options.copy ? await copyExport(home, files, now()) : undefined;
  await saveProposal(home, proposal);
  return { proposal, imported, ...(copy && { copy }) };
}

export interface Accepted { applied: Change[]; stale: Change[] }

/** Applies the chosen proposed changes to the stored profile (validated, with a backup) and settles them. */
export async function acceptChanges(home: HomePaths, store: ProfileStore, ids: ReadonlySet<string>, source: ImportSource = 'linkedin'): Promise<Accepted> {
  const proposal = await readProposal(home, source);
  if (!proposal) return { applied: [], stale: [] };
  const chosen = proposal.changes.filter(({ id }) => ids.has(id));
  const { profile, applied, stale } = applyChanges(await store.read(), chosen, ids);
  if (applied.length) await store.write(profile);
  await settleChanges(home, ids, source);
  return {
    applied: chosen.filter(({ id }) => applied.includes(id)),
    stale: chosen.filter(({ id }) => stale.includes(id)),
  };
}
