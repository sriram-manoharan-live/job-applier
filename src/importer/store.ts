import { lstat, mkdir, readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { writeFileAtomic } from '../home/atomic.ts';
import type { HomePaths } from '../home/layout.ts';
import { changeSchema, type Change } from './diff.ts';
import type { ExportFile } from './zip.ts';

export const SOURCES = ['linkedin', 'resume'] as const;
export type ImportSource = (typeof SOURCES)[number];
const proposalFile = (source: ImportSource): string => `${source}-proposal.json`;

/** What an import left for the candidate to decide: the profile changes, never the raw export. */
export const proposalSchema = z.strictObject({
  /** A proposal saved before resumes could be imported has no source: it came from LinkedIn. */
  source: z.enum(SOURCES).default('linkedin'),
  createdAt: z.iso.datetime(),
  changes: z.array(changeSchema),
  files: z.strictObject({ found: z.array(z.string()), missing: z.array(z.string()) }),
  /** LinkedIn only: the applied jobs added to the board. */
  applications: z.strictObject({ added: z.number(), duplicates: z.number(), savedJobs: z.number() }).optional(),
  /** Resume only: how many values were left out because the resume's text does not back them, by section. */
  dropped: z.record(z.string(), z.number()).optional(),
});

export type Proposal = z.input<typeof proposalSchema> & { source: ImportSource };

export const importsDir = (home: HomePaths): string => path.join(home.root, 'imports');

/** `~/.job-applier/imports/`, private (0700) and a real directory: a symlink there would carry the files elsewhere. */
async function ensureImports(home: HomePaths): Promise<string> {
  const directory = importsDir(home);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (!(await lstat(directory)).isDirectory()) throw new Error(`${directory} must be a real directory, not a symlink`);
  return directory;
}

export async function saveProposal(home: HomePaths, proposal: Proposal): Promise<void> {
  const parsed = proposalSchema.parse(proposal);
  await writeFileAtomic(path.join(await ensureImports(home), proposalFile(parsed.source)), `${JSON.stringify(parsed)}\n`);
}

/** The pending proposal, or undefined when there is none (or what is there is not one). */
export async function readProposal(home: HomePaths, source: ImportSource = 'linkedin'): Promise<Proposal | undefined> {
  try {
    return { ...proposalSchema.parse(JSON.parse(await readFile(path.join(importsDir(home), proposalFile(source)), 'utf8'))), source };
  } catch {
    return undefined;
  }
}

/** Takes the decided changes off the proposal; the proposal goes away with its last change. */
export async function settleChanges(home: HomePaths, ids: ReadonlySet<string>, source: ImportSource = 'linkedin'): Promise<Proposal | undefined> {
  const proposal = await readProposal(home, source);
  if (!proposal) return undefined;
  const changes: Change[] = proposal.changes.filter(({ id }) => !ids.has(id));
  if (changes.length === 0) {
    await rm(path.join(importsDir(home), proposalFile(source)), { force: true });
    return undefined;
  }
  const next = { ...proposal, changes };
  await saveProposal(home, next);
  return next;
}

/** A private copy of the export's CSV files, so the original can be deleted. Returns the folder's name. */
export async function copyExport(home: HomePaths, files: readonly ExportFile[], now: Date): Promise<string> {
  const name = `linkedin-${now.toISOString().replace(/[:.]/g, '-')}`;
  const directory = path.join(await ensureImports(home), name);
  await mkdir(directory, { mode: 0o700 });
  for (const [index, file] of files.entries()) {
    // Flat and numbered: an entry's own path never becomes a path here.
    await writeFileAtomic(path.join(directory, `${String(index + 1).padStart(2, '0')}-${path.basename(file.name).replace(/[^\w. -]/g, '_')}`), file.text);
  }
  return name;
}

/** Deletes everything under `imports/` (the proposal and any copies); returns how many items there were. */
export async function pruneImports(home: HomePaths): Promise<number> {
  const directory = importsDir(home);
  const entries = await readdir(directory).catch(() => [] as string[]);
  for (const entry of entries) await rm(path.join(directory, entry), { recursive: true, force: true });
  return entries.length;
}
