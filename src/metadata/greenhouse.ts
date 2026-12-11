import { z } from 'zod';
import type { AtsTarget, ExpectedQuestion, JobHints } from '../types.ts';

const questions = z.array(z.object({ label: z.string().trim().min(1), required: z.boolean() }));
const responseSchema = z.object({
  id: z.number().int(),
  questions,
  location_questions: questions.nullish(),
  compliance: z.array(z.object({ questions })).nullish(),
  demographic_questions: z.object({ questions }).nullish(),
});

export function greenhouseEndpoint({ boardToken, jobId }: AtsTarget): URL | undefined {
  if (!boardToken || !/^[\w-]+$/.test(boardToken) || !/^\d+$/.test(jobId)) return;
  return new URL(`https://boards-api.greenhouse.io/v1/boards/${boardToken}/jobs/${jobId}?questions=true`);
}

export function greenhouseHints(payload: unknown, { jobId }: AtsTarget): JobHints | undefined {
  const data = responseSchema.parse(payload);
  if (String(data.id) !== jobId) return;

  const groups: [ExpectedQuestion['source'], z.infer<typeof questions>][] = [
    ['questions', data.questions],
    ['location_questions', data.location_questions ?? []],
    ['compliance', data.compliance?.flatMap((group) => group.questions) ?? []],
    ['demographic_questions', data.demographic_questions?.questions ?? []],
  ];
  const expectedQuestions = groups.flatMap(([source, entries]) =>
    entries.map((question) => ({ ...question, source })),
  );
  return { open: true, expectedQuestions };
}
