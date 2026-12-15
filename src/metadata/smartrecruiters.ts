import { z } from 'zod';
import type { AtsTarget, JobHints } from '../types.ts';

// SmartRecruiters' public Posting API: a posting's id and whether it is still open. It publishes no
// screening questions, so a posting's expected questions stay unknown.
const responseSchema = z.object({ id: z.string(), active: z.boolean().optional() });

export function smartrecruitersEndpoint({ boardToken, jobId }: AtsTarget): URL | undefined {
  // A oneclick link names the publication (a UUID), which the Posting API does not take.
  if (!boardToken || !/^[\w-]+$/.test(boardToken) || !/^\d{6,20}$/.test(jobId)) return;
  return new URL(`https://api.smartrecruiters.com/v1/companies/${boardToken}/postings/${jobId}`);
}

export function smartrecruitersHints(payload: unknown, { jobId }: AtsTarget): JobHints | undefined {
  const data = responseSchema.parse(payload);
  if (data.id !== jobId) return;
  return { open: data.active ?? 'unknown', expectedQuestions: [] };
}
