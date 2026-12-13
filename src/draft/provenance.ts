import path from 'node:path';
import { z } from 'zod';
import { writeFileAtomic } from '../home/atomic.ts';
import type { HomePaths } from '../home/layout.ts';
import { normalizeQuestionKey } from '../profile/normalize.ts';
import type { ProfileSource } from '../profile/source.ts';
import { readPrivateFile } from '../state/files.ts';

/** How a saved answer came to be: approved from an AI draft (R46). Answers typed by hand carry no record. */
export const AI_DRAFT_APPROVED = 'ai-draft-approved';

const fileSchema = z.strictObject({
  version: z.literal(1),
  scopes: z.record(z.string(), z.record(z.string(), z.strictObject({ source: z.literal(AI_DRAFT_APPROVED), at: z.iso.datetime() }))),
});
type ProvenanceFile = z.infer<typeof fileSchema>;

export const provenancePath = (home: HomePaths): string => path.join(home.root, 'answer-sources.json');

/** The answers bank a record belongs to: the role's, or the single profile file's. */
export const provenanceScope = (source: ProfileSource): string => source.kind === 'role' ? `role:${source.role}` : 'profile';

async function read(home: HomePaths): Promise<ProvenanceFile> {
  const raw = await readPrivateFile(provenancePath(home));
  if (raw === undefined) return { version: 1, scopes: {} };
  try {
    return fileSchema.parse(JSON.parse(raw));
  } catch {
    // Only a label is lost: the answers themselves are in the bank.
    return { version: 1, scopes: {} };
  }
}

const write = (home: HomePaths, file: ProvenanceFile) => writeFileAtomic(provenancePath(home), `${JSON.stringify(file, null, 2)}\n`);

export async function markApproved(home: HomePaths, scope: string, key: string, at: Date): Promise<void> {
  const file = await read(home);
  file.scopes[scope] = { ...file.scopes[scope], [normalizeQuestionKey(key)]: { source: AI_DRAFT_APPROVED, at: at.toISOString() } };
  await write(home, file);
}

/** Drops the label when the candidate edits or removes the answer by hand. */
export async function clearApproved(home: HomePaths, scope: string, key: string): Promise<void> {
  const file = await read(home);
  const normalized = normalizeQuestionKey(key);
  if (!file.scopes[scope] || !Object.hasOwn(file.scopes[scope], normalized)) return;
  delete file.scopes[scope][normalized];
  await write(home, file);
}

/** The keys of a bank whose answers were approved from AI drafts. */
export async function approvedKeys(home: HomePaths, scope: string): Promise<string[]> {
  return Object.keys((await read(home)).scopes[scope] ?? {}).sort();
}
