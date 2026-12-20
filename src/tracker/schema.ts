import { z } from 'zod';
import { appIdSchema, atsName, roleSlug, timestamp } from '../state/schema.ts';
import { STATUSES } from './lifecycle.ts';
import { BOARD_NAMES } from '../boards/index.ts';

const text = z.string().min(1).max(500);

export const statusSchema = z.enum(STATUSES);
/**
 * The ATS of an application made through this tool, `linkedin` for one imported from the candidate's own export, or
 * the job board the candidate applied on themselves in assisted mode (R52).
 */
export const entryAts = z.union([atsName, z.enum(BOARD_NAMES)]);

export const sourceSchema = z.enum(['cli', 'portal', 'mail', 'import']);
export type Source = z.infer<typeof sourceSchema>;

/** One thing that happened. `ref` points at a step or a message id, never at message content. */
export const eventSchema = z.strictObject({
  type: text,
  at: timestamp,
  source: sourceSchema,
  status: statusSchema,
  ref: text.optional(),
  note: text.optional(),
});

/** Job data only: the company, the posting and where the application stands. Nothing about the candidate. */
export const entrySchema = z.strictObject({
  appId: appIdSchema,
  ats: entryAts,
  company: text,
  title: text.nullable(),
  jobUrl: z.url({ protocol: /^https?$/ }).nullable(),
  status: statusSchema,
  /** The role profile the application was last filled with (R55); a slug, never a profile value. */
  role: roleSlug.optional(),
  /** How the application was last run (SRI-127): a dry run or a real application. Absent for an entry made elsewhere. */
  mode: z.enum(['live', 'dry-run']).optional(),
  createdAt: timestamp,
  updatedAt: timestamp,
  events: z.array(eventSchema),
});

export const trackerFileSchema = z.strictObject({
  schemaVersion: z.literal(1),
  applications: z.array(entrySchema),
}).refine((file) => new Set(file.applications.map((entry) => entry.appId)).size === file.applications.length);

export type TrackerEvent = z.infer<typeof eventSchema>;
export type TrackerEntry = z.infer<typeof entrySchema>;
export type TrackerFile = z.infer<typeof trackerFileSchema>;
