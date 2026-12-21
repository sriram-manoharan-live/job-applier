import { createHash } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import { writeFileAtomic } from '../home/atomic.ts';
import type { HomePaths } from '../home/layout.ts';
import { normalizeQuestionKey } from '../profile/normalize.ts';
import type { ProfileSource } from '../profile/source.ts';
import { readPrivateFile } from '../state/files.ts';
import { SOURCE_KINDS } from './schema.ts';

/** How a saved answer came to be: approved from an AI draft (R46). Answers typed by hand carry no record. */
export const AI_DRAFT_APPROVED = 'ai-draft-approved';
/** Written by the model into the bank (R56): filled at once, but a real submit waits until the candidate reviews it. */
export const AI_ANSWER = 'ai';

const approvedSchema = z.strictObject({ source: z.literal(AI_DRAFT_APPROVED), at: z.iso.datetime() });
const aiSchema = z.strictObject({
  source: z.literal(AI_ANSWER),
  at: z.iso.datetime(),
  model: z.string().max(100),
  /** How it was made: by the setup wizard, or live during an application. */
  via: z.enum(['setup', 'live']),
  reviewed: z.boolean(),
  reviewedAt: z.iso.datetime().optional(),
  /** Set when the candidate changed the model's value on review: a form filled before that holds the old one. */
  edited: z.boolean().optional(),
  /** The verified quotes from the candidate's own sources that back the answer. */
  sources: z.array(z.strictObject({ kind: z.enum(SOURCE_KINDS), quote: z.string().min(1).max(2000) })).max(20),
  /** The question as the form asked it, so a review can check an edited answer against the field. */
  question: z.strictObject({
    label: z.string().min(1).max(1000),
    type: z.enum(['text', 'textarea', 'select', 'multiselect', 'radio', 'checkbox', 'date', 'file']),
    options: z.array(z.string()).max(500).optional(),
  }),
  /** Ties the record to the value it describes: a different value in the bank is not the model's. */
  valueHash: z.string().regex(/^[a-f0-9]{64}$/),
});
const recordSchema = z.union([approvedSchema, aiSchema]);
export type AiRecord = z.infer<typeof aiSchema>;
type ProvenanceRecord = z.infer<typeof recordSchema>;

const fileSchema = z.strictObject({
  version: z.union([z.literal(1), z.literal(2)]),
  scopes: z.record(z.string(), z.record(z.string(), recordSchema)),
});
type ProvenanceFile = z.infer<typeof fileSchema>;

export const provenancePath = (home: HomePaths): string => path.join(home.root, 'answer-sources.json');

/** The answers bank a record belongs to: the role's, or the single profile file's. */
export const provenanceScope = (source: ProfileSource): string => source.kind === 'role' ? `role:${source.role}` : 'profile';

/** A stable fingerprint of an answer value: never stored next to anything that would reveal it. */
export const valueHash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');

async function read(home: HomePaths): Promise<ProvenanceFile> {
  const raw = await readPrivateFile(provenancePath(home));
  if (raw === undefined) return { version: 2, scopes: {} };
  try {
    return fileSchema.parse(JSON.parse(raw));
  } catch {
    // Only labels are lost: the answers themselves are in the bank.
    return { version: 2, scopes: {} };
  }
}

const write = (home: HomePaths, file: ProvenanceFile) =>
  writeFileAtomic(provenancePath(home), `${JSON.stringify({ ...file, version: 2 }, null, 2)}\n`);

async function setRecord(home: HomePaths, scope: string, key: string, record: ProvenanceRecord): Promise<void> {
  const file = await read(home);
  file.scopes[scope] = { ...file.scopes[scope], [normalizeQuestionKey(key)]: record };
  await write(home, file);
}

export const markApproved = (home: HomePaths, scope: string, key: string, at: Date): Promise<void> =>
  setRecord(home, scope, key, { source: AI_DRAFT_APPROVED, at: at.toISOString() });

/** Records that the model wrote this answer and the candidate has not reviewed it yet. */
export const markAiAnswer = (home: HomePaths, scope: string, key: string, record: Omit<AiRecord, 'source' | 'reviewed'>): Promise<void> =>
  setRecord(home, scope, key, { ...record, source: AI_ANSWER, reviewed: false });

/** Drops the label when the candidate edits or removes the answer by hand. */
export async function clearApproved(home: HomePaths, scope: string, key: string): Promise<void> {
  const file = await read(home);
  const normalized = normalizeQuestionKey(key);
  if (!file.scopes[scope] || !Object.hasOwn(file.scopes[scope], normalized)) return;
  delete file.scopes[scope][normalized];
  await write(home, file);
}

/** The keys of a bank whose answers were approved from AI drafts, or written by the model and since reviewed. */
export async function approvedKeys(home: HomePaths, scope: string): Promise<string[]> {
  return Object.entries((await read(home)).scopes[scope] ?? {})
    .filter(([, record]) => record.source === AI_DRAFT_APPROVED || record.reviewed)
    .map(([key]) => key).sort();
}

/** Every answer the model wrote into a bank, by normalized key. */
export async function aiRecords(home: HomePaths, scope: string): Promise<Record<string, AiRecord>> {
  const records: Record<string, AiRecord> = {};
  for (const [key, record] of Object.entries((await read(home)).scopes[scope] ?? {})) {
    if (record.source === AI_ANSWER) records[key] = record;
  }
  return records;
}

/** Marks a model-written answer reviewed: accepted as it was, or edited to `newValue`. */
export async function markReviewed(home: HomePaths, scope: string, key: string, at: Date, newValue?: unknown): Promise<void> {
  const file = await read(home);
  const normalized = normalizeQuestionKey(key);
  const record = file.scopes[scope]?.[normalized];
  if (record?.source !== AI_ANSWER) return;
  const edited = newValue !== undefined && valueHash(newValue) !== record.valueHash;
  file.scopes[scope]![normalized] = {
    ...record, reviewed: true, reviewedAt: at.toISOString(),
    ...(edited && { edited: true, valueHash: valueHash(newValue) }),
  };
  await write(home, file);
}

/** Keep review requirements when a role's directory is copied or moved. */
export async function copyReviewRecords(home: HomePaths, from: string, to: string): Promise<void> {
  const file = await read(home);
  file.scopes[`role:${to}`] = file.scopes[`role:${from}`] ?? {};
  await write(home, file);
}
