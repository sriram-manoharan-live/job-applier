import { z } from 'zod';
import { parseWorkdayPosting, publicUrl } from '../resolve/ats-url.ts';
import type { AtsTarget, JobHints } from '../types.ts';

const responseSchema = z.object({
  jobPostingInfo: z.object({
    jobReqId: z.string(),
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

export function workdayHints(payload: unknown, { jobId }: AtsTarget): JobHints | undefined {
  const { jobReqId, canApply, includeResumeParsing, questionnaireId } = responseSchema.parse(payload).jobPostingInfo;
  const requisitionId = jobId.replace(/-\d+$/, '');
  if (jobReqId !== jobId && jobReqId !== requisitionId) return;
  const hints: JobHints = { open: canApply, expectedQuestions: [] };
  if (includeResumeParsing !== undefined) hints.includeResumeParsing = includeResumeParsing;
  if (questionnaireId != null) hints.questionnaireId = questionnaireId;
  return hints;
}
