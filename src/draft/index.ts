import type { HomePaths } from '../home/layout.ts';
import { LlmError, type LlmProvider, type LlmUsage } from '../llm/provider.ts';
import type { LoadedProfile } from '../profile/index.ts';
import type { ApplicationStore } from '../state/index.ts';
import type { PendingQuestion } from '../types.ts';
import { costOf, estimate, type Estimate, type Price } from './cost.ts';
import { neverDraftCategory, neverDraftReason } from './guard.ts';
import { DRAFT_INSTRUCTIONS, questionBlock, sourcesBlock } from './prompt.ts';
import { draftJsonSchema, type Draft, type NeverDraftCategory } from './schema.ts';
import { collectSources, type Sources } from './sources.ts';
import { currentDrafts, questionHash, readDrafts, writeDrafts } from './store.ts';
import { REASONS, verifyDraft } from './verify.ts';

export { decideDraft, DRAFT_ACTIONS, DraftDecisionError, nextDraft, type DraftAction } from './approve.ts';
export { formatUsd, priceOf, type Estimate, type Price } from './cost.ts';
export { AI_DRAFT_APPROVED, approvedKeys, clearApproved, provenanceScope } from './provenance.ts';
export type { Draft, DraftStatus } from './schema.ts';
export { currentDrafts, DraftStoreError, readDrafts } from './store.ts';

/** Extra page text a driver captured for a question: its help text. */
export type HelpText = Readonly<Record<string, string>>;

export interface PlanOptions {
  home: HomePaths;
  /** The profile the application is filled with (its role merged over the base). */
  profile: LoadedProfile;
  /** The questions to draft: the pending ones without a current draft. */
  questions: readonly PendingQuestion[];
  help?: HelpText;
  jobDescription?: string;
  price: Price;
}

export interface DraftPlan {
  sources: Sources;
  /** The cached part of every request: the candidate's sources. */
  context: string;
  /** Each question with the reason it will not be sent, when there is one. */
  items: { question: PendingQuestion; prompt?: string; category?: NeverDraftCategory }[];
  /** For the questions that go to the model; never-draft ones cost nothing. */
  estimate: Estimate;
}

/**
 * Works out what a batch would send and cost (R46), before anything is sent: the candidate's sources, the guard's
 * verdict on each question (a never-draft question is never sent), and a local token and cost estimate.
 */
export async function planDrafts({ home, profile, questions, help = {}, jobDescription, price }: PlanOptions): Promise<DraftPlan> {
  const sources = await collectSources(home, profile);
  const context = sourcesBlock(sources);
  const items = questions.map((question) => {
    const category = neverDraftCategory({ question, help: help[question.key] });
    return category ? { question, category } : { question, prompt: questionBlock({ question, help: help[question.key], jobDescription }) };
  });
  const sent = items.flatMap(({ prompt }) => prompt ? [prompt.length] : []);
  return { sources, context, items, estimate: estimate(DRAFT_INSTRUCTIONS.length + context.length, sent, price) };
}

export interface RunOptions {
  plan: DraftPlan;
  provider: LlmProvider;
  store: ApplicationStore;
  appId: string;
  /** Pending questions as stored, so drafts for questions no longer pending are dropped. */
  pending: readonly PendingQuestion[];
  price: Price;
  /** The per-run cap in US dollars; reached, the remaining questions are left to the candidate. API provider only. */
  capUsd: number;
  now?: () => Date;
  /** Wall-clock, for the timing in the stats. */
  clock?: () => number;
}

/** What a batch did: counts, tokens, cost and time only. Never a prompt, a source, a question or an answer. */
export interface DraftStats {
  drafted: number;
  needsCandidate: number;
  neverDraft: number;
  usage: LlmUsage;
  usd: number;
  durationMs: number;
  capReached: boolean;
}

/** Errors that would fail every other question too: the batch stops (what it drafted so far is kept). */
const FATAL = new Set(['auth', 'rate-limit', 'unavailable']);

/**
 * Drafts each planned question, one call each over the shared cached sources, checks every answer (`verifyDraft`), and
 * stores the drafts with the application. Nothing is saved to the answers bank and nothing is filled: that waits for
 * the candidate's decision (`decideDraft`).
 */
export async function runDrafts(options: RunOptions): Promise<{ drafts: Draft[]; stats: DraftStats }> {
  const { plan, provider, store, appId, pending, price, capUsd, now = () => new Date(), clock = Date.now } = options;
  const started = clock();
  const usage: LlmUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let usd = 0;
  let capReached = false;
  const billed = provider.kind === 'anthropic';
  const fresh: Draft[] = [];
  const schema = draftJsonSchema();
  let fatal: unknown;
  for (const { question, prompt, category } of plan.items) {
    const base = { key: question.key, questionHash: questionHash(question) };
    if (category) {
      fresh.push({ ...base, status: 'never-draft', category, sources: [], reason: neverDraftReason(category) });
      continue;
    }
    if (fatal !== undefined || (billed && usd >= capUsd)) {
      capReached ||= fatal === undefined;
      fresh.push({ ...base, status: 'needs-candidate', sources: [], reason: fatal === undefined ? REASONS.capReached : REASONS.failed });
      continue;
    }
    try {
      const reply = await provider.draftAnswer({ instructions: DRAFT_INSTRUCTIONS, context: plan.context, question: prompt!, jsonSchema: schema });
      if (reply.usage) {
        for (const part of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) usage[part] += reply.usage[part];
        usd += costOf(reply.usage, price);
      }
      fresh.push({ ...base, ...await verifyDraft(question, reply.output, plan.sources) });
    } catch (error) {
      if (!(error instanceof LlmError)) throw error;
      if (FATAL.has(error.kind)) fatal = error;
      fresh.push({ ...base, status: 'needs-candidate', sources: [], reason: REASONS.failed });
    }
  }
  const stored = await readDrafts(store, appId).catch(() => undefined);
  const kept = currentDrafts(stored, pending).filter(({ key }) => !fresh.some((draft) => draft.key === key));
  const drafts = pending.flatMap((question) => [...kept, ...fresh].filter(({ key }) => key === question.key));
  const timestamp = now().toISOString();
  await writeDrafts(store, { version: 1, appId, createdAt: stored?.createdAt ?? timestamp, updatedAt: timestamp, drafts });
  if (fatal !== undefined) throw fatal;
  return {
    drafts,
    stats: {
      drafted: fresh.filter(({ status }) => status === 'drafted').length,
      needsCandidate: fresh.filter(({ status }) => status === 'needs-candidate').length,
      neverDraft: fresh.filter(({ status }) => status === 'never-draft').length,
      usage, usd, durationMs: clock() - started, capReached,
    },
  };
}

/** The pending questions that have no current draft yet: only these are sent again. */
export async function undrafted(store: ApplicationStore, appId: string, pending: readonly PendingQuestion[]): Promise<PendingQuestion[]> {
  const drafted = new Set(currentDrafts(await readDrafts(store, appId), pending).map(({ key }) => key));
  return pending.filter(({ key }) => !drafted.has(key));
}
