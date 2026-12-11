import { z } from 'zod';
import { parseWorkdayPosting, publicUrl } from '../resolve/ats-url.ts';
import type { AtsTarget, JobHints } from '../types.ts';

const responseSchema = z.object({
  jobPostingInfo: z.object({
    canApply: z.boolean(),
    includeResumeParsing: z.boolean().optional(),
    questionnaireId: z.string().nullish(),
  }),
});

export function workdayEndpoint({ applyUrl, tenant, jobId }: AtsTarget): URL | undefined {
  const url = publicUrl(applyUrl);
  if (!url) return;
  const posting = parseWorkdayPosting(url.hostname, url.pathname.replace(/\/$/, ''));
  if (!posting || posting.tenant !== tenant || posting.jobId !== jobId) return;
  return new URL(`https://${url.hostname}/wday/cxs/${posting.tenant}/${posting.site}/job/${posting.jobPath}`);
}

export function workdayHints(payload: unknown): JobHints {
  const { canApply, includeResumeParsing, questionnaireId } = responseSchema.parse(payload).jobPostingInfo;
  const hints: JobHints = { open: canApply, expectedQuestions: [] };
  if (includeResumeParsing !== undefined) hints.includeResumeParsing = includeResumeParsing;
  if (questionnaireId != null) hints.questionnaireId = questionnaireId;
  return hints;
}
