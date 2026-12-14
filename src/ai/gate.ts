import { aiRecords, type AiRecord } from '../draft/provenance.ts';
import type { HomePaths } from '../home/layout.ts';
import { normalizeQuestionKey } from '../profile/normalize.ts';
import type { ApplicationState } from '../state/index.ts';

/** The provenance scope of the bank an application was filled from: its role's, or the single profile file's. */
export const stateScope = (state: Pick<ApplicationState, 'role'>): string => state.role ? `role:${state.role}` : 'profile';

/** One AI answer an application used, and where its record is. */
export interface UsedAiAnswer {
  scope: string;
  key: string;
  label: string;
  record: AiRecord;
}

/**
 * The AI answers an application used (R56): the ones the model wrote during its runs, and any field filled from a
 * bank answer the model wrote (by the setup wizard, or for an earlier application).
 */
export async function usedAiAnswers(home: HomePaths, state: Pick<ApplicationState, 'role' | 'fields' | 'aiAnswers'>): Promise<UsedAiAnswer[]> {
  const scope = stateScope(state);
  const cache = new Map<string, Record<string, AiRecord>>();
  const recordsOf = async (name: string) => {
    if (!cache.has(name)) cache.set(name, await aiRecords(home, name));
    return cache.get(name)!;
  };
  const used = new Map<string, UsedAiAnswer>();
  const add = (name: string, key: string, record: AiRecord | undefined) => {
    if (record) used.set(`${name}\u0000${key}`, { scope: name, key, label: record.question.label, record });
  };
  for (const { scope: name, recordKey } of state.aiAnswers ?? []) add(name, recordKey, (await recordsOf(name))[recordKey]);
  const bank = await recordsOf(scope);
  for (const field of state.fields) {
    if (field.status !== 'filled') continue;
    for (const candidate of [field.key, field.label ?? '']) {
      const key = normalizeQuestionKey(candidate);
      if (key) add(scope, key, bank[key]);
    }
  }
  return [...used.values()];
}

export interface AiReview {
  /** Labels of answers the candidate has not accepted or edited yet. */
  unreviewed: string[];
  /** Labels of answers edited after this session filled the form: the page still holds the old value. */
  stale: string[];
}

/** What the submit gate needs to know about an application's AI answers (R56). */
export async function aiReview(home: HomePaths, state: Pick<ApplicationState, 'role' | 'fields' | 'aiAnswers' | 'session'>): Promise<AiReview> {
  const started = state.session ? Date.parse(state.session.startedAt) : Number.NaN;
  const review: AiReview = { unreviewed: [], stale: [] };
  for (const { label, record } of await usedAiAnswers(home, state)) {
    if (!record.reviewed) review.unreviewed.push(label);
    else if (record.edited && record.reviewedAt && !(Date.parse(record.reviewedAt) < started)) review.stale.push(label);
  }
  return review;
}
