import { createHash } from 'node:crypto';
import path from 'node:path';
import { writeFileAtomic } from '../home/atomic.ts';
import type { ApplicationStore } from '../state/index.ts';
import { readPrivateFile } from '../state/files.ts';
import type { PendingQuestion } from '../types.ts';
import { draftsFileSchema, type Draft, type DraftsFile } from './schema.ts';

export const DRAFTS_FILE = 'drafts.json';

/** The drafts beside the application's state (0600 in its 0700 directory); `apply prune` removes them with it. */
export const draftsPath = (store: ApplicationStore, appId: string): string => path.join(store.paths(appId).directory, DRAFTS_FILE);

/** A question as it was asked: its key, label, type, options and whether it is required. */
export const questionHash = ({ key, label, type, options, required }: PendingQuestion): string =>
  createHash('sha256').update(JSON.stringify([key, label, type, options ?? [], required])).digest('hex');

export class DraftStoreError extends Error {}

/** The stored drafts, or undefined when there are none. A damaged file is refused, never half read. */
export async function readDrafts(store: ApplicationStore, appId: string): Promise<DraftsFile | undefined> {
  const raw = await readPrivateFile(draftsPath(store, appId));
  if (raw === undefined) return undefined;
  let data: unknown;
  try {
    data = JSON.parse(raw) as unknown;
  } catch {
    throw new DraftStoreError('The stored drafts are damaged: run `apply draft` again');
  }
  const parsed = draftsFileSchema.safeParse(data);
  if (!parsed.success || parsed.data.appId !== appId) throw new DraftStoreError('The stored drafts are damaged: run `apply draft` again');
  return parsed.data;
}

export async function writeDrafts(store: ApplicationStore, file: DraftsFile): Promise<void> {
  await writeFileAtomic(draftsPath(store, file.appId), `${JSON.stringify(draftsFileSchema.parse(file), null, 2)}\n`);
}

/** The drafts that still match the pending questions, in their order; a draft for a changed question is dropped. */
export function currentDrafts(file: DraftsFile | undefined, questions: readonly PendingQuestion[]): Draft[] {
  if (!file) return [];
  return questions.flatMap((question) => {
    const draft = file.drafts.find(({ key }) => key === question.key);
    return draft && draft.questionHash === questionHash(question) ? [draft] : [];
  });
}
