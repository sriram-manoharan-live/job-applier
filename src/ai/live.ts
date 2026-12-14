import { priceOf } from '../draft/cost.ts';
import { sourcesBlock } from '../draft/prompt.ts';
import { markAiAnswer, provenanceScope, valueHash } from '../draft/provenance.ts';
import { collectSources } from '../draft/sources.ts';
import type { AnswerValue } from '../engine/answers.ts';
import type { HomePaths } from '../home/layout.ts';
import type { LlmProvider } from '../llm/provider.ts';
import { saveAnswer } from '../profile/answers.ts';
import type { LoadedProfile } from '../profile/index.ts';
import { normalizeQuestionKey } from '../profile/normalize.ts';
import type { ProfileSource } from '../profile/source.ts';
import type { PendingQuestion } from '../types.ts';
import { answerQuestion, type AnswerContext } from './answer.ts';
import { createBudget } from './budget.ts';
import { companyKey, isCompanySpecific, lookupCompanyAnswer, saveCompanyAnswer } from './company.ts';

/** Settings live answering needs (R56), from `config.llm`. */
export interface LiveSettings {
  model: string;
  liveEffort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  maxApplicationCostUsd: number;
  pricing?: { input: number; output: number; cacheRead: number; cacheWrite: number } | undefined;
}

/** One unknown question the model answered (or a company answer reused), to fill now. */
export interface LiveAnswer {
  key: string;
  value: AnswerValue;
  /** The provenance scope the record is under: the bank's, or the bank's company scope. */
  scope: string;
  /** The record's key in that scope (a company answer's key has the company's name taken out). */
  recordKey: string;
}

export interface LiveRound {
  answered: LiveAnswer[];
  /** How many questions still need the candidate. */
  asked: number;
  /** Model calls made this round. */
  calls: number;
  /** The provider stopped working (credentials, rate limit, outage): no more calls for this run. */
  stopped: boolean;
}

export interface LiveRequest {
  questions: readonly PendingQuestion[];
  profile: LoadedProfile;
  /** The employer, for company-specific questions. */
  company: string;
  jobDescription?: string | undefined;
}

/** What the engine asks when a driver needs input it does not have (R56). */
export interface LiveAnswerer {
  answer(request: LiveRequest): Promise<LiveRound>;
}

export interface LiveOptions {
  home: HomePaths;
  /** The bank answers go to: the selected role's, or the profile file's. */
  source: ProfileSource;
  provider: LlmProvider;
  settings: LiveSettings;
  now?: () => Date;
}

/** The scope of company-specific answers: never the shared bank, so they are never filled for another employer. */
export const companyScope = (scope: string, company: string): string => `${scope}|company:${normalizeQuestionKey(company)}`;

/**
 * Live answering for one application (R56): each unknown question is answered by the model from the candidate's own
 * sources, checked, filled and saved under the role's normalized question key, so the next application fills it from
 * the bank with no call. Company-specific questions are saved for that company only. Never-draft questions, and any
 * answer that fails a check, are left to the candidate. One budget per application.
 */
export function createLiveAnswerer({ home, source, provider, settings, now = () => new Date() }: LiveOptions): LiveAnswerer {
  const price = priceOf(settings.model, settings.pricing);
  const budget = createBudget({ home, kind: 'live', model: settings.model, price, capUsd: settings.maxApplicationCostUsd, billed: provider.kind === 'anthropic', now });
  const scope = provenanceScope(source);
  let stopped = false;
  let context: AnswerContext | undefined;

  return {
    async answer({ questions, profile, company, jobDescription }) {
      // The sources are read once per application: the same cached prefix for every call.
      if (!context) {
        const sources = await collectSources(home, profile);
        context = { provider, sources, context: sourcesBlock(sources), effort: settings.liveEffort, onUsage: (usage) => budget.add(usage) };
      }
      const ctx = context;
      const round: LiveRound = { answered: [], asked: 0, calls: 0, stopped };
      for (const question of questions) {
        const key = normalizeQuestionKey(question.key);
        const specific = isCompanySpecific(question.label, company);
        const ownKey = specific ? companyKey(question.label, company) : key;
        const saved = specific ? await lookupCompanyAnswer(source, company, ownKey) : {};
        if (saved.own !== undefined) {
          round.answered.push({ key, value: saved.own as AnswerValue, scope: companyScope(scope, company), recordKey: ownKey });
          continue;
        }
        if (stopped || !budget.open) {
          round.asked += 1;
          continue;
        }
        const result = await answerQuestion(ctx, { question, jobDescription, template: saved.template, company, now: now() });
        if (!(result.status === 'ask' && result.neverDraft)) round.calls += 1;
        if (result.status === 'ask') {
          round.asked += 1;
          if (result.fatal) stopped = round.stopped = true;
          continue;
        }
        const record = {
          at: now().toISOString(), model: settings.model, via: 'live' as const, sources: result.sources,
          question: { label: question.label.slice(0, 1000), type: question.type, ...(question.options?.length && { options: question.options }) },
          valueHash: valueHash(result.value),
        };
        if (specific) {
          await saveCompanyAnswer(source, company, ownKey, result.value);
          await markAiAnswer(home, companyScope(scope, company), ownKey, record);
          round.answered.push({ key, value: result.value, scope: companyScope(scope, company), recordKey: ownKey });
        } else {
          await saveAnswer(source, key, result.value);
          await markAiAnswer(home, scope, key, record);
          round.answered.push({ key, value: result.value, scope, recordKey: key });
        }
      }
      return round;
    },
  };
}
