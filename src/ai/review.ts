import { aiRecords, clearApproved, markReviewed, provenanceScope, valueHash, type AiRecord } from '../draft/provenance.ts';
import { AnswerError, checkAnswer, type AnswerValue } from '../engine/answers.ts';
import type { HomePaths } from '../home/layout.ts';
import { removeAnswer, saveAnswer } from '../profile/answers.ts';
import { normalizeQuestionKey } from '../profile/normalize.ts';
import { loadFromSource, type ProfileSource } from '../profile/source.ts';
import { readPrivateFile } from '../state/files.ts';
import type { PendingQuestion } from '../types.ts';
import { companyAnswersPath, removeCompanyAnswer, saveCompanyAnswer } from './company.ts';

/** One answer the model wrote into a bank (R56), as the candidate reviews it. */
export interface AiAnswerItem {
  /** The provenance scope: the bank's, or `<bank>|company:<name>` for a company-specific answer. */
  scope: string;
  key: string;
  /** The employer, for a company-specific answer. */
  company?: string;
  question: AiRecord['question'];
  value: AnswerValue;
  sources: AiRecord['sources'];
  via: AiRecord['via'];
  model: string;
  at: string;
  reviewed: boolean;
}

export type ReviewAction = 'accept' | 'edit' | 'reject';
export const REVIEW_ACTIONS: readonly ReviewAction[] = ['accept', 'edit', 'reject'];

/** A decision that cannot be made: no such answer, or a value the field does not take. Never quotes a value. */
export class ReviewError extends Error {}

const COMPANY = '|company:';

const companyOf = (scope: string): string | undefined => scope.includes(COMPANY) ? scope.slice(scope.indexOf(COMPANY) + COMPANY.length) : undefined;

async function companyAnswers(source: ProfileSource): Promise<Record<string, Record<string, AnswerValue>>> {
  const raw = await readPrivateFile(companyAnswersPath(source));
  try {
    return raw === undefined ? {} : JSON.parse(raw) as Record<string, Record<string, AnswerValue>>;
  } catch {
    return {};
  }
}

/** The scopes that belong to a bank: its own, and its company-specific ones. */
async function scopesOf(source: ProfileSource): Promise<string[]> {
  const scope = provenanceScope(source);
  const companies = Object.keys(await companyAnswers(source)).sort();
  return [scope, ...companies.map((company) => `${scope}${COMPANY}${company}`)];
}

/**
 * The answers the model wrote into this bank, with their current values. An answer the candidate has since changed or
 * removed by hand is no longer the model's, and is left out.
 */
export async function listAiAnswers(home: HomePaths, source: ProfileSource, options: { unreviewedOnly?: boolean } = {}): Promise<AiAnswerItem[]> {
  const bank = (await loadFromSource(source)).answers as Record<string, AnswerValue>;
  const companies = await companyAnswers(source);
  const items: AiAnswerItem[] = [];
  for (const scope of await scopesOf(source)) {
    const company = companyOf(scope);
    // Company scopes come from the company file's own keys.
    const values = company === undefined ? bank : companies[company]!;
    for (const [key, record] of Object.entries(await aiRecords(home, scope)).sort(([a], [b]) => a.localeCompare(b))) {
      const value = values[key];
      if (value === undefined || valueHash(value) !== record.valueHash) continue;
      if (options.unreviewedOnly && record.reviewed) continue;
      items.push({
        scope, key, ...(company !== undefined && { company }), question: record.question, value, sources: record.sources,
        via: record.via, model: record.model, at: record.at, reviewed: record.reviewed,
      });
    }
  }
  return items;
}

export interface DecideOptions {
  home: HomePaths;
  source: ProfileSource;
  scope: string;
  key: string;
  action: ReviewAction;
  value?: unknown;
  now?: () => Date;
}

/**
 * The candidate's review of one model-written answer (R56). Accept keeps it as it is; edit saves the candidate's value
 * (checked against the field) in its place; reject removes it from the bank, so the question is asked next time.
 * Accepted and edited answers count as reviewed for the submit gate.
 */
export async function decideAiAnswer({ home, source, scope, key, action, value, now = () => new Date() }: DecideOptions): Promise<void> {
  const normalized = normalizeQuestionKey(key);
  const item = (await listAiAnswers(home, source)).find((candidate) => candidate.scope === scope && candidate.key === normalized);
  if (!item) throw new ReviewError('No AI answer is saved under that question');
  const company = item.company;
  if (action === 'accept') {
    await markReviewed(home, scope, normalized, now());
    return;
  }
  if (action === 'reject') {
    if (company === undefined) await removeAnswer(source, normalized);
    else await removeCompanyAnswer(source, company, normalized);
    await clearApproved(home, scope, normalized);
    return;
  }
  const question: PendingQuestion = { key: normalized, ...item.question, required: true };
  let checked: AnswerValue | undefined;
  try {
    checked = await checkAnswer(question, value);
  } catch (error) {
    throw new ReviewError((error as AnswerError).message);
  }
  if (company === undefined) await saveAnswer(source, normalized, checked);
  else await saveCompanyAnswer(source, company, normalized, checked);
  // The record moves to the new value: reviewed, and noted as changed so a form filled before is refilled.
  await markReviewed(home, scope, normalized, now(), checked);
}

/** Accepts every unreviewed answer in a bank (the bulk "accept all" of the review page). */
export async function acceptAll(home: HomePaths, source: ProfileSource, now: () => Date = () => new Date()): Promise<number> {
  const items = await listAiAnswers(home, source, { unreviewedOnly: true });
  for (const item of items) await markReviewed(home, item.scope, item.key, now());
  return items.length;
}
