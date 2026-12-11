import { z } from 'zod';
import type { AtsTarget, ExpectedQuestion, JobHints } from '../types.ts';

const questions = z.array(z.object({ label: z.string().trim().min(1), required: z.boolean() }));
const responseSchema = z.object({
  id: z.number().int(),
  questions,
  location_questions: questions.nullish(),
  compliance: questions.nullish(),
  demographic_questions: z.object({ questions }).nullish(),
});

export function greenhouseEndpoint({ boardToken, jobId }: AtsTarget): URL | undefined {
  if (!boardToken || !/^[\w-]+$/.test(boardToken) || !/^\d+$/.test(jobId)) return;
  return new URL(`https://boards-api.greenhouse.io/v1/boards/${boardToken}/jobs/${jobId}?questions=true`);
}

export function greenhouseHints(payload: unknown, { jobId }: AtsTarget): JobHints | undefined {
  const data = responseSchema.parse(payload);
  if (String(data.id) !== jobId) return;

  const groups = {
    questions: data.questions,
    location_questions: data.location_questions ?? [],
    compliance: data.compliance ?? [],
    demographic_questions: data.demographic_questions?.questions ?? [],
  } satisfies Record<ExpectedQuestion['source'], unknown>;

  const expectedQuestions = (Object.keys(groups) as ExpectedQuestion['source'][]).flatMap(
    (source) => groups[source].map((question) => ({ ...question, source })),
  );
  return { open: true, expectedQuestions };
}
