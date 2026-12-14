import type { DraftInput, DraftOutput, LlmProvider } from '../../src/llm/provider.ts';

/** The parts of a provider a resume-import test does not use. */
export const resumeOnly = {
  kind: 'anthropic' as const,
  draftAnswer: async (): Promise<DraftOutput> => { throw new Error('drafting is not used in this test'); },
  structured: async (): Promise<never> => { throw new Error('structured answers are not used in this test'); },
};

/** What a fake model answers for one question: by the question's label, or a function of the whole request. */
export type FakeAnswer = Record<string, unknown> | ((input: DraftInput) => unknown);

export interface FakeDrafter extends LlmProvider {
  calls: DraftInput[];
}

/**
 * A fake drafting model (R46): no network, answers from a table keyed by the question label in the request. A label
 * the table does not know gets a "needs the candidate" reply.
 */
export function fakeDrafter(answers: FakeAnswer, options: { kind?: LlmProvider['kind']; usage?: DraftOutput['usage']; fail?: (input: DraftInput) => Error | undefined } = {}): FakeDrafter {
  const calls: DraftInput[] = [];
  return {
    label: 'Fake model (test)',
    kind: options.kind ?? 'anthropic',
    calls,
    extractResume: async () => { throw new Error('resume import is not used in this test'); },
    structured: async () => { throw new Error('structured answers are not used in this test'); },
    async draftAnswer(input) {
      calls.push(input);
      const failure = options.fail?.(input);
      if (failure) throw failure;
      let output: unknown;
      if (typeof answers === 'function') output = answers(input);
      else {
        const json = /<untrusted_question>\n(.*)\n<\/untrusted_question>/s.exec(input.question)![1]!;
        const { label } = JSON.parse(json) as { label: string };
        output = answers[label] ?? { answer: '', option: null, confidence: 'low', sources: [], needsCandidate: true, reason: 'Not in the sources' };
      }
      return { output, ...(options.usage && { usage: options.usage }) };
    },
  };
}

/** A model answer grounded in one quote. */
export const grounded = (answer: string, kind: 'profile' | 'answers' | 'resume' | 'linkedin', quote: string, extra: Record<string, unknown> = {}) =>
  ({ answer, option: null, confidence: 'high', sources: [{ kind, quote }], needsCandidate: false, reason: 'Stated in your sources', ...extra });
