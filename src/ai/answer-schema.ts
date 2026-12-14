import { z } from 'zod';
import { takesMany } from '../engine/answers.ts';
import { CONFIDENCE, SOURCE_KINDS, type DraftOutput } from '../draft/schema.ts';
import type { PendingQuestion } from '../types.ts';

/** The shape of an answer the field takes (R56): the schema the model must answer in. */
export type AnswerShape = 'text' | 'choice' | 'choices' | 'yes-no' | 'number' | 'date';

/** Free-text questions that ask for a count: answered as a number, so "five-ish" cannot come back. */
const NUMERIC = /\b(how many|number of|years? of|years?\b.*\bexperience|how long|notice period in (days|weeks)|team size|size of (the|your) team|largest team)\b/i;

export function answerShape(question: PendingQuestion): AnswerShape {
  const options = question.options ?? [];
  if (options.length && takesMany(question)) return 'choices';
  if (options.length) return 'choice';
  if (question.type === 'checkbox') return 'yes-no';
  if (question.type === 'date') return 'date';
  if (question.type === 'text' && NUMERIC.test(question.label)) return 'number';
  return 'text';
}

const common = {
  sources: z.array(z.strictObject({ kind: z.enum(SOURCE_KINDS), quote: z.string() })),
  confidence: z.enum(CONFIDENCE),
  needsCandidate: z.boolean(),
  reason: z.string(),
};

/**
 * The structured-output schema for one question: the answer's own type, so a choice can only be one of the page's
 * options and a yes/no only a boolean. Every key is required (structured outputs need that).
 */
export function answerSchema(question: PendingQuestion) {
  const options = question.options ?? [];
  const shape = answerShape(question);
  const answer = shape === 'choice' ? z.enum(options as [string, ...string[]]).nullable()
    : shape === 'choices' ? z.array(z.enum(options as [string, ...string[]]))
      : shape === 'yes-no' ? z.boolean().nullable()
        : shape === 'number' ? z.number().nullable()
          : shape === 'date' ? z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/)
            : z.string();
  return z.strictObject({ answer, ...common });
}

export type ShapedAnswer = z.infer<ReturnType<typeof answerSchema>>;

/**
 * The shaped answer in the common draft form `verifyDraft` checks: a list is one option per line, a boolean is
 * "yes"/"no", a number is its digits. A null (the model had nothing) is an empty answer that needs the candidate.
 */
export function toDraftOutput(question: PendingQuestion, shaped: ShapedAnswer): DraftOutput {
  const { answer, ...rest } = shaped;
  const shape = answerShape(question);
  const text = answer === null ? ''
    : Array.isArray(answer) ? answer.join('\n')
      : typeof answer === 'boolean' ? (answer ? 'yes' : 'no')
        : String(answer);
  return {
    ...rest,
    answer: text,
    option: shape === 'choice' && text ? text : null,
    needsCandidate: rest.needsCandidate || text === '',
  };
}
