import { checkAnswer, takesMany } from '../engine/answers.ts';
import { normalizeForQuote } from '../resume/verify.ts';
import type { PendingQuestion } from '../types.ts';
import { draftOutputSchema, type Draft } from './schema.ts';
import type { Sources } from './sources.ts';

/** A quote shorter than this proves nothing: "a" or "Go" is in almost any text. */
export const MIN_QUOTE_CHARS = 4;
const MAX_REASON = 300;

export const REASONS = {
  unusable: 'The model\'s answer could not be used: please answer this one',
  declined: 'Your sources do not answer this: please answer it',
  lowConfidence: 'The draft was not confident enough to offer: please answer this one',
  ungrounded: 'No quote from your own sources backs this answer: please answer it',
  notAnOption: 'The model picked something that is not one of the options: please choose',
  invalid: 'The draft does not fit this field: please answer it',
  capReached: 'The cost cap for this run was reached before this question: please answer it',
  failed: 'The model could not be asked about this question: please answer it',
} as const;

type Checked = Pick<Draft, 'status' | 'answer' | 'confidence' | 'sources' | 'reason'>;

const needsCandidate = (reason: string, confidence?: Draft['confidence']): Checked =>
  ({ status: 'needs-candidate', sources: [], reason, ...(confidence && { confidence }) });

const plain = (text: string) => text.replace(/\p{Cc}/gu, ' ').trim().slice(0, MAX_REASON);

/** The proposed value in the field's own terms, or undefined when it is not a legal answer for that field. */
function proposedValue(question: PendingQuestion, answer: string, option: string | null): unknown {
  const options = question.options ?? [];
  if (options.length && takesMany(question)) {
    const chosen = answer.split('\n').map((line) => line.trim()).filter(Boolean);
    // Exactly one of the field's options, each: no near-misses, no invented ones.
    return chosen.length && chosen.every((item) => options.includes(item)) ? chosen : undefined;
  }
  if (options.length) {
    const picked = option ?? answer.trim();
    return options.includes(picked) ? picked : undefined;
  }
  return answer;
}

/**
 * Checks one model answer against the question and the candidate's sources (R46): the schema, the option list, every
 * quote verbatim in the source it names, the confidence, and the field's own rules. Anything that fails is handed to
 * the candidate with no proposed answer: a draft is never a silent guess.
 */
export async function verifyDraft(question: PendingQuestion, raw: unknown, sources: Sources): Promise<Checked> {
  const parsed = draftOutputSchema.safeParse(raw);
  if (!parsed.success) return needsCandidate(REASONS.unusable);
  const output = parsed.data;
  if (output.needsCandidate) return needsCandidate(plain(output.reason) || REASONS.declined);
  if (output.confidence === 'low') return needsCandidate(REASONS.lowConfidence, 'low');
  const haystacks = new Map<string, string>();
  const verified: Draft['sources'] = [];
  for (const { kind, quote } of output.sources) {
    const text = sources[kind];
    const needle = normalizeForQuote(quote);
    if (!text || needle.length < MIN_QUOTE_CHARS) continue;
    if (!haystacks.has(kind)) haystacks.set(kind, normalizeForQuote(text));
    if (haystacks.get(kind)!.includes(needle) && !verified.some((seen) => seen.kind === kind && seen.quote === quote.trim())) {
      verified.push({ kind, quote: quote.trim().slice(0, 2000) });
    }
  }
  if (!verified.length) return needsCandidate(REASONS.ungrounded, output.confidence);
  const proposed = proposedValue(question, output.answer, output.option);
  if (proposed === undefined) return needsCandidate(REASONS.notAnOption, output.confidence);
  let answer;
  try {
    answer = await checkAnswer(question, proposed);
  } catch {
    // checkAnswer throws only AnswerError: the value is not legal for this field.
    return needsCandidate(REASONS.invalid, output.confidence);
  }
  if (answer === undefined) return needsCandidate(REASONS.invalid, output.confidence);
  return { status: 'drafted', answer, confidence: output.confidence, sources: verified.slice(0, 20), reason: plain(output.reason) };
}
