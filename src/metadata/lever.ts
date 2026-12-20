import { z } from 'zod';
import type { AtsTarget, JobHints } from '../types.ts';

const responseSchema = z.object({ id: z.string() });

/** Lever's public postings API: `api.lever.co` (the EU host has `api.eu.lever.co`). */
export function leverEndpoint({ boardToken, jobId, applyUrl }: AtsTarget): URL | undefined {
  if (!boardToken || !/^[\w.-]+$/.test(boardToken) || !/^[\da-f-]{36}$/.test(jobId)) return;
  const eu = URL.parse(applyUrl)?.hostname === 'jobs.eu.lever.co';
  return new URL(`https://api${eu ? '.eu' : ''}.lever.co/v0/postings/${boardToken}/${jobId}`);
}

/** The API names no application questions, so a found posting only confirms the job is open (R8). */
export function leverHints(payload: unknown, { jobId }: AtsTarget): JobHints | undefined {
  const data = responseSchema.parse(payload);
  if (data.id.toLowerCase() !== jobId) return;
  return { open: true, expectedQuestions: [] };
}
