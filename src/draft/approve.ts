import { AnswerError, checkAnswer, type AnswerValue } from '../engine/answers.ts';
import type { HomePaths } from '../home/layout.ts';
import { saveAnswer } from '../profile/answers.ts';
import type { ProfileSource } from '../profile/source.ts';
import type { ApplicationStore } from '../state/index.ts';
import type { PendingQuestion } from '../types.ts';
import { markApproved, provenanceScope } from './provenance.ts';
import type { Draft } from './schema.ts';
import { currentDrafts, readDrafts, writeDrafts } from './store.ts';

export type DraftAction = 'accept' | 'edit' | 'reject';
export const DRAFT_ACTIONS: readonly DraftAction[] = ['accept', 'edit', 'reject'];

/** A decision the draft's state does not allow, or a value the field does not take. The message never quotes a value. */
export class DraftDecisionError extends Error {}

/**
 * The next state of a draft (R46). Accept takes the model's own proposal, so only a `drafted` one; reject only sets
 * one aside, so only a `drafted` one; edit is the candidate's own answer, allowed whatever the draft was (including a
 * question the model never drafted). Nothing here writes: `decideDraft` saves an accepted or edited value.
 */
export async function nextDraft(draft: Draft, question: PendingQuestion, action: DraftAction, value?: unknown): Promise<Draft> {
  if (action === 'accept') {
    if (draft.status !== 'drafted' || draft.answer === undefined) throw new DraftDecisionError('Only a drafted answer can be accepted');
    return { ...draft, status: 'accepted', value: draft.answer };
  }
  if (action === 'reject') {
    if (draft.status !== 'drafted') throw new DraftDecisionError('Only a drafted answer can be rejected');
    // The rejected proposal is not kept: nothing can fill it later.
    const rejected: Draft = { ...draft, status: 'rejected' };
    delete rejected.answer;
    return rejected;
  }
  let checked: AnswerValue | undefined;
  try {
    checked = await checkAnswer(question, value);
  } catch (error) {
    // checkAnswer throws only AnswerError, whose message names the question and never the value.
    throw new DraftDecisionError((error as AnswerError).message);
  }
  if (checked === undefined) throw new DraftDecisionError(`Answer for "${question.key}" is empty`);
  return { ...draft, status: 'edited', value: checked };
}

export interface DecideOptions {
  home: HomePaths;
  store: ApplicationStore;
  appId: string;
  questions: readonly PendingQuestion[];
  /** The profile the application is filled with: the accepted answer goes to its bank (the role's, or the base's). */
  source: ProfileSource;
  key: string;
  action: DraftAction;
  value?: unknown;
  now?: () => Date;
}

/**
 * Records the candidate's decision on one draft. An accepted or edited answer is saved to the answers bank, labelled
 * `ai-draft-approved` when it was the model's proposal, so the next application fills it like any saved answer. A
 * rejected or undecided draft is never written anywhere a form is filled from.
 */
export async function decideDraft(options: DecideOptions): Promise<Draft> {
  const { home, store, appId, questions, source, key, action, value, now = () => new Date() } = options;
  const file = await readDrafts(store, appId);
  const question = questions.find((candidate) => candidate.key === key);
  const draft = question && currentDrafts(file, [question])[0];
  if (!file || !question || !draft) throw new DraftDecisionError('No current draft for that question: draft the answers again');
  const next = await nextDraft(draft, question, action, value);
  if (next.status === 'accepted' || next.status === 'edited') {
    await saveAnswer(source, question.key, next.value);
    // Edited text is the candidate's own; it is still labelled when it began as a draft the model proposed.
    if (next.status === 'accepted' || draft.status === 'drafted') await markApproved(home, provenanceScope(source), question.key, now());
  }
  await writeDrafts(store, {
    ...file, updatedAt: now().toISOString(),
    drafts: file.drafts.map((stored) => stored.key === key ? next : stored),
  });
  return next;
}
