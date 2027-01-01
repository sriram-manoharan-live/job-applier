import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ROLE_SLUG } from '../profile/role-slug.ts';
import { parseAtsUrl, urlSpecs } from '../resolve/ats-url.ts';
import type { AtsTarget, FieldStatus, PendingQuestion, RunMode } from '../types.ts';

export const atsName = z.enum(['workday', 'greenhouse', 'ashby', 'jobvite', 'lever', 'smartrecruiters', 'icims', 'bamboohr', 'rippling', 'recruitee', 'teamtailor', 'ukg', 'adp', 'paylocity', 'dayforce', 'workable', 'successfactors', 'zohorecruit', 'manatal', 'comeet', 'freshteam', 'paycom', 'paycor', 'clearcompany', 'applicantpro', 'bullhorn', 'ceipal', 'generic']);
export const appIdSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const timestamp = z.iso.datetime();
const text = z.string().min(1);
export const jobId = text.regex(/^[\w./%:-]+$/);
/** The role profile an application was filled with (R55); absent for a single-file profile and older states. */
export const roleSlug = z.string().regex(ROLE_SLUG);

export function applicationId(target: Pick<AtsTarget, 'ats' | 'jobId'>): string {
  return createHash('sha256').update(JSON.stringify([target.ats, target.jobId])).digest('hex');
}

const targetSchema = z.object({
  ats: atsName,
  jobId,
  tenant: text.optional(),
  boardToken: text.optional(),
  applyUrl: z.url({ protocol: /^https?$/ }),
}) satisfies z.ZodType<AtsTarget>;

const mode = z.enum(['live', 'dry-run']) satisfies z.ZodType<RunMode>;
const field = z.object({
  key: text,
  step: text,
  label: text.optional(),
  status: z.enum(['filled', 'mismatch', 'skipped']),
  required: z.boolean().optional(),
  unanswered: z.literal(true).optional(),
  ai: z.literal(true).optional(),
  corrected: z.literal(true).optional(),
}) satisfies z.ZodType<FieldStatus>;
const question = z.object({
  key: text,
  label: text,
  type: z.enum(['text', 'textarea', 'select', 'multiselect', 'radio', 'checkbox', 'date', 'file']),
  options: z.array(z.string()).optional(),
  required: z.boolean(),
}) satisfies z.ZodType<PendingQuestion>;

function persistedTarget(target: AtsTarget): AtsTarget {
  const url = new URL(target.applyUrl);
  const route = new URLSearchParams();
  for (const key of ['gh_jid', 'p']) {
    const value = url.searchParams.get(key);
    // Only known routing parameters with the expected shape survive.
    if (!value) continue;
    const routeJobId = key === 'gh_jid'
      ? (target.ats === 'greenhouse' ? /^(\d+)$/.exec(value)?.[1] : undefined)
      : (target.ats === 'jobvite' ? /^job\/([\w-]+)\/apply$/.exec(value)?.[1] : undefined);
    if (routeJobId === undefined) continue;
    if (routeJobId !== target.jobId) throw new Error('Application URL routes to a different job ID');
    route.set(key, value);
  }
  // A posting named in its query (UKG's opportunityId, ADP's cid and jobId, R49) keeps the query its own
  // URL rule builds, and only when that names this very posting.
  const own = urlSpecs.some(({ ats, urls }) => ats === target.ats && urls.query) ? parseAtsUrl(url) : undefined;
  const named = own?.ats === target.ats && own.jobId === target.jobId ? new URL(own.applyUrl).search : '';
  url.username = '';
  url.password = '';
  url.hash = '';
  // iCIMS's posting opens its application only with its apply route (R49): exactly that, nothing else.
  if (target.ats === 'icims' && url.searchParams.get('mode') === 'apply' && url.searchParams.get('apply') === 'yes') {
    route.set('mode', 'apply');
    route.set('apply', 'yes');
  }
  // A generic portal's query can be what names the posting (R48): it is the page as given.
  if (target.ats !== 'generic') url.search = named || route.toString();
  return { ...target, applyUrl: url.href };
}

export const stateSchema = z.object({
  schemaVersion: z.literal(1),
  appId: appIdSchema,
  ats: atsName,
  target: targetSchema.transform(persistedTarget),
  mode,
  profileFingerprint: z.string().regex(/^p2:[a-f0-9]{64}$/),
  role: roleSlug.optional(),
  currentStep: text,
  completedSteps: z.array(text),
  fields: z.array(field),
  pendingQuestions: z.array(question),
  lastResult: z.object({
    // `cancelled`: stopped by the candidate (SRI-126); `interrupted`: its process ended without closing the run.
    status: z.enum(['review', 'needs-input', 'blocked', 'unsupported', 'error', 'submitted', 'cancelled', 'interrupted']),
    step: text,
  }).nullable(),
  finished: z.boolean(),
  /** The multi-page walker's progress (R47): the pages walked, in order. */
  walker: z.object({
    pages: z.array(text).min(1).max(100),
  }).optional(),
  /**
   * Answers the model wrote during this application's runs (R56): the form key, and the provenance record that says
   * whether the candidate has reviewed it. A real submit waits until every one is reviewed.
   */
  aiAnswers: z.array(z.object({ key: text, scope: z.string().min(1).max(300), recordKey: text })).max(500).optional(),
  /**
   * SRI-124: labels (never values) of fields the site prefilled at the review stop that the profile did not fill:
   * the candidate checks them.
   */
  prefilled: z.array(text).max(500).optional(),
  /**
   * The run that last drove the application; the submission gate (R17) checks it is still current:
   * not ended, and its pid is the running process.
   */
  session: z.object({
    id: z.uuid(),
    pid: z.number().int().positive(),
    startedAt: timestamp,
    reviewReachedAt: timestamp.nullable(),
    /** Set when the browser closes; a process killed outright leaves it unset. */
    endedAt: timestamp.optional(),
  }).optional(),
  createdAt: timestamp,
  updatedAt: timestamp,
}).refine((state) => state.ats === state.target.ats &&
  state.appId === applicationId(state.target) &&
  new Set(state.completedSteps).size === state.completedSteps.length &&
  (state.finished || (state.lastResult?.status !== 'submitted' &&
    !state.completedSteps.includes(state.currentStep))) &&
  Date.parse(state.updatedAt) >= Date.parse(state.createdAt));

export type ApplicationState = z.infer<typeof stateSchema>;

export function validate<T>(schema: z.ZodType<T>, value: unknown, label: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new Error(`Invalid ${label}`);
  return parsed.data;
}

export function parseJson(data: string): unknown {
  try {
    return JSON.parse(data) as unknown;
  } catch {
    throw new Error('Invalid JSON');
  }
}
