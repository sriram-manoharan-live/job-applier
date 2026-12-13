import { z } from 'zod';
import { AnswerValueSchema } from '../profile/schema.ts';

/** Where a drafted answer may come from: only the candidate's own material (R46). */
export const SOURCE_KINDS = ['profile', 'answers', 'resume', 'linkedin'] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

export const CONFIDENCE = ['low', 'medium', 'high'] as const;
export type Confidence = (typeof CONFIDENCE)[number];

/** What the model returns for one question. Every key is required (nullable where optional) for structured output. */
export const draftOutputSchema = z.strictObject({
  answer: z.string(),
  option: z.string().nullable(),
  confidence: z.enum(CONFIDENCE),
  sources: z.array(z.strictObject({ kind: z.enum(SOURCE_KINDS), quote: z.string() })),
  needsCandidate: z.boolean(),
  reason: z.string(),
});
export type DraftOutput = z.infer<typeof draftOutputSchema>;

export const draftJsonSchema = (): Record<string, unknown> => z.toJSONSchema(draftOutputSchema, { target: 'draft-7' }) as Record<string, unknown>;

/**
 * A draft's life: the model proposes (`drafted`), or the tool decides the candidate must answer (`needs-candidate`,
 * `never-draft`); the candidate then accepts, edits or rejects. Only `accepted` and `edited` reach the answers bank.
 */
export const DRAFT_STATUSES = ['drafted', 'needs-candidate', 'never-draft', 'accepted', 'edited', 'rejected'] as const;
export type DraftStatus = (typeof DRAFT_STATUSES)[number];

export const NEVER_DRAFT = ['demographic', 'disability', 'veteran', 'work-authorization', 'attestation', 'criminal', 'salary', 'file'] as const;
export type NeverDraftCategory = (typeof NEVER_DRAFT)[number];

const quoteSchema = z.strictObject({ kind: z.enum(SOURCE_KINDS), quote: z.string().min(1).max(2000) });

export const draftSchema = z.strictObject({
  /** The pending question's key. */
  key: z.string().min(1),
  /** Ties the draft to the question as it was asked: a changed label, type or option list discards it. */
  questionHash: z.string().regex(/^[a-f0-9]{64}$/),
  status: z.enum(DRAFT_STATUSES),
  /** The model's proposal: present only for a draft that passed every check. */
  answer: AnswerValueSchema.optional(),
  /** What was saved to the bank, once accepted or edited. */
  value: AnswerValueSchema.optional(),
  confidence: z.enum(CONFIDENCE).optional(),
  /** Verified quotes only. */
  sources: z.array(quoteSchema).max(20),
  /** Why the candidate must answer, or the model's short explanation of a draft. */
  reason: z.string().max(500),
  category: z.enum(NEVER_DRAFT).optional(),
});
export type Draft = z.infer<typeof draftSchema>;

export const draftsFileSchema = z.strictObject({
  version: z.literal(1),
  appId: z.string().regex(/^[a-f0-9]{64}$/),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  drafts: z.array(draftSchema),
});
export type DraftsFile = z.infer<typeof draftsFileSchema>;
