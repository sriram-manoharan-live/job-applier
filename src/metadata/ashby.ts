import { z } from 'zod';
import { parseAtsUrl } from '../resolve/ats-url.ts';
import type { AtsTarget, JobHints } from '../types.ts';

const responseSchema = z.object({
  jobs: z.array(z.object({ jobUrl: z.string(), isListed: z.boolean() })),
});

export function ashbyEndpoint({ boardToken, jobId }: AtsTarget): URL | undefined {
  if (!boardToken || !/^[\w-]+$/.test(boardToken) || !/^[\w-]+$/.test(jobId)) return;
  return new URL(`https://api.ashbyhq.com/posting-api/job-board/${boardToken}`);
}

export function ashbyHints(payload: unknown, { boardToken, jobId }: AtsTarget): JobHints | undefined {
  const { jobs } = responseSchema.parse(payload);
  const org = boardToken?.toLowerCase();
  const listed = jobs.some((job) => {
    if (!job.isListed) return false;
    const posting = parseAtsUrl(job.jobUrl);
    return posting?.ats === 'ashby' && posting.jobId === jobId
      && posting.boardToken?.toLowerCase() === org;
  });
  if (listed) return { open: true, expectedQuestions: [] };
}
