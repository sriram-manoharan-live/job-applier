import { readFile, realpath } from 'node:fs/promises';
import type { HomePaths } from '../home/layout.ts';
import { writeProfile } from '../profile/index.ts';
import { Tracker, type ImportedApplied } from '../tracker/index.ts';
import { applyChanges, proposeProfileDiff, type Change } from './diff.ts';
import { parseExport, readExport } from './linkedin.ts';
import { copyExport, readProposal, saveProposal, settleChanges, type Proposal } from './store.ts';

export { applyChanges, changeSchema, proposeProfileDiff, type Change } from './diff.ts';
export { ExportError } from './zip.ts';
export { importsDir, pruneImports, readProposal, saveProposal, settleChanges, type Proposal } from './store.ts';

export interface ImportOptions {
  home: HomePaths;
  /** The profile the changes are proposed against. */
  profilePath: string;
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

async function storedProfile(profilePath: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(await realpath(profilePath), 'utf8')) as Record<string, unknown>;
}

/**
 * Reads the candidate's own LinkedIn export (R42). The applied jobs go on the board at once, as applied elsewhere;
 * the profile changes are only proposed, and wait in `imports/` until the candidate accepts them.
 */
export async function importLinkedIn(options: ImportOptions): Promise<ImportResult> {
  const { home, profilePath, source, now = () => new Date() } = options;
  const files = await readExport(source);
  const exported = parseExport(files);
  const imported = options.applications === false
    ? { added: 0, duplicates: 0 }
    : await new Tracker(home, { now }).importApplied(exported.applications);
  const proposal: Proposal = {
    createdAt: now().toISOString(),
    changes: proposeProfileDiff(await storedProfile(profilePath), exported),
    files: exported.files,
    applications: { ...imported, savedJobs: exported.savedJobs.length },
  };
  const copy = options.copy ? await copyExport(home, files, now()) : undefined;
  await saveProposal(home, proposal);
  return { proposal, imported, ...(copy && { copy }) };
}

export interface Accepted { applied: Change[]; stale: Change[] }

/** Applies the chosen proposed changes to the stored profile (validated, with a backup) and settles them. */
export async function acceptChanges(home: HomePaths, profilePath: string, ids: ReadonlySet<string>): Promise<Accepted> {
  const proposal = await readProposal(home);
  if (!proposal) return { applied: [], stale: [] };
  const chosen = proposal.changes.filter(({ id }) => ids.has(id));
  const { profile, applied, stale } = applyChanges(await storedProfile(profilePath), chosen, ids);
  if (applied.length) await writeProfile(profilePath, profile);
  await settleChanges(home, ids);
  return {
    applied: chosen.filter(({ id }) => applied.includes(id)),
    stale: chosen.filter(({ id }) => stale.includes(id)),
  };
}
