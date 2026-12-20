import { lstat, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { priceOf, tokensFor, type Estimate } from '../draft/cost.ts';
import { neverDraftCategory } from '../draft/guard.ts';
import { questionBlock, sourcesBlock } from '../draft/prompt.ts';
import { markAiAnswer, provenanceScope, valueHash } from '../draft/provenance.ts';
import { CONFIDENCE, SOURCE_KINDS } from '../draft/schema.ts';
import { collectSources, type Sources } from '../draft/sources.ts';
import { MIN_QUOTE_CHARS } from '../draft/verify.ts';
import { writeFileAtomic } from '../home/atomic.ts';
import type { HomePaths } from '../home/layout.ts';
import { LlmError, type LlmProvider } from '../llm/provider.ts';
import { saveAnswer } from '../profile/answers.ts';
import type { LoadedProfile } from '../profile/index.ts';
import { answersQuestion } from '../profile/normalize.ts';
import { layerDir, readRoleFiles, writeRoleFiles } from '../profile/roles.ts';
import type { ProfileSource } from '../profile/source.ts';
import { defaultResumePath } from '../resume/index.ts';
import { MAX_PDF_BYTES } from '../resume/pdf.ts';
import { normalizeForQuote } from '../resume/verify.ts';
import { readPrivateFile } from '../state/files.ts';
import type { PendingQuestion } from '../types.ts';
import { ANSWER_INSTRUCTIONS, checkTypedAnswer, FATAL_KINDS } from './answer.ts';
import { answerSchema } from './answer-schema.ts';
import { questionBank } from './bank.ts';
import { createBudget, type Budget } from './budget.ts';
import { unsupportedClaims } from './claims.ts';

/** Bank questions per call: one structured object with one typed answer each. */
export const CHUNK = 20;
const MAX_TOKENS = 16_000;
/** Output allowance per bank question and for the profile call, for the estimate. */
const OUTPUT_PER_QUESTION = 600;
const OUTPUT_FOR_PROFILE = 3_000;

/** The candidate's own description of the role they are setting up: their text, not a web page's. */
export interface RoleBrief {
  title: string;
  description?: string | undefined;
}

export const PROFILE_INSTRUCTIONS = [
  'Draft the candidate\'s profile for the role described in <role_brief>, from their own sources only.',
  'headline: one line (under 120 characters) naming the role and the candidate\'s strongest relevant experience.',
  'summary: 2-4 sentences in the first person. skills: the candidate\'s skills that matter most for this role, most relevant first, each exactly as written in a source.',
  'Never add a skill, employer, title, number or degree that the sources do not state. Cite each fact with a quote copied exactly from its source.',
].join('\n');

const quotes = z.array(z.strictObject({ kind: z.enum(SOURCE_KINDS), quote: z.string() }));

export const profileDraftSchema = z.strictObject({
  headline: z.string(),
  summary: z.string(),
  skills: z.array(z.string()),
  sources: quotes,
  confidence: z.enum(CONFIDENCE),
});
export type ProfileDraftOutput = z.infer<typeof profileDraftSchema>;

/** A role profile the wizard proposed, waiting for the candidate (`profile.draft.json` beside the role). */
export interface ProfileDraft {
  version: 1;
  createdAt: string;
  model: string;
  headline?: string;
  summary?: string;
  skills: string[];
  sources: { kind: (typeof SOURCE_KINDS)[number]; quote: string }[];
}

const storedDraftSchema = z.strictObject({
  version: z.literal(1),
  createdAt: z.iso.datetime(),
  model: z.string(),
  headline: z.string().optional(),
  summary: z.string().optional(),
  skills: z.array(z.string()),
  sources: quotes,
}) satisfies z.ZodType<ProfileDraft>;

export const profileDraftPath = (source: Extract<ProfileSource, { kind: 'role' }>): string =>
  path.join(layerDir(source.home, source.role), 'profile.draft.json');

/** The brief as delimited data: the candidate's own words, but kept apart from the instructions all the same. */
const briefBlock = (brief: RoleBrief) =>
  `<role_brief>\n${JSON.stringify({ title: brief.title, ...(brief.description && { description: brief.description.slice(0, 20_000) }) }).replace(/</g, '\\u003c')}\n</role_brief>`;

/** The bank in chunks of `CHUNK`, each answered by one call in one object: `q1`, `q2`, … */
export function chunkSchema(questions: readonly PendingQuestion[]) {
  return z.strictObject(Object.fromEntries(questions.map((question, index) => [`q${index + 1}`, answerSchema(question)])));
}

const chunkPrompt = (questions: readonly PendingQuestion[], brief: RoleBrief) => [
  briefBlock(brief),
  'Answer each of these common application questions for this role, each under its id (q1, q2, …) in the schema.',
  ...questions.map((question, index) => `q${index + 1}:\n${questionBlock({ question })}`),
].join('\n\n');

/** Quotes that are really in the sources they name. */
function verifiedQuotes(raw: ProfileDraftOutput['sources'], sources: Sources): ProfileDraft['sources'] {
  return raw.filter(({ kind, quote }) => {
    const text = sources[kind];
    const needle = normalizeForQuote(quote);
    return text !== undefined && needle.length >= MIN_QUOTE_CHARS && normalizeForQuote(text).includes(needle);
  }).slice(0, 20).map(({ kind, quote }) => ({ kind, quote: quote.trim().slice(0, 2000) }));
}

export interface SetupPlan {
  sources: Sources;
  context: string;
  pdf?: Buffer;
  /** The bank questions that will be sent: not guarded, not already answered. */
  questions: PendingQuestion[];
  /** Bank questions the candidate answers (never drafted) or has already answered. */
  skipped: { neverDraft: number; answered: number };
  estimate: Estimate;
}

async function resumePdf(home: HomePaths): Promise<Buffer | undefined> {
  const file = defaultResumePath(home);
  const info = await lstat(file).catch(() => undefined);
  return info?.isFile() && info.size <= MAX_PDF_BYTES ? readFile(file) : undefined;
}

/** What the wizard would send and cost, before anything is sent (R56). */
export async function planSetup({ home, profile, brief, provider, model, pricing, extracted }: {
  extracted?: string;
  home: HomePaths; profile: LoadedProfile; brief: RoleBrief; provider: LlmProvider; model: string; pricing?: SetupSettings['pricing'];
}): Promise<SetupPlan> {
  const sources = await collectSources(home, profile, extracted);
  const context = sourcesBlock(sources);
  // The API reads the PDF itself (layout and all); Claude Code has its text among the sources.
  const pdf = provider.kind === 'anthropic' && extracted === undefined ? await resumePdf(home) : undefined;
  const skills = [...profile.skills, ...(sources.linkedin ? linkedinSkills(sources.linkedin) : [])];
  const skipped = { neverDraft: 0, answered: 0 };
  const questions = questionBank(skills).filter((question) => {
    if (neverDraftCategory({ question })) return ++skipped.neverDraft < 0;
    if (Object.keys(profile.answers).some((stored) => answersQuestion(stored, question.key))) return ++skipped.answered < 0;
    return true;
  });
  // A PDF page costs about what its text does twice over (the text and the page image).
  const prefix = tokensFor(ANSWER_INSTRUCTIONS.length + context.length + (pdf ? 2 * (sources.resume?.length ?? 0) : 0));
  const prompts = [briefBlock(brief).length + PROFILE_INSTRUCTIONS.length];
  for (let start = 0; start < questions.length; start += CHUNK) prompts.push(chunkPrompt(questions.slice(start, start + CHUNK), brief).length);
  const own = prompts.reduce((sum, chars) => sum + tokensFor(chars), 0);
  const outputTokens = OUTPUT_FOR_PROFILE + questions.length * OUTPUT_PER_QUESTION;
  const price = priceOf(model, pricing);
  // The prefix is written to the cache by the first call and read by every later one.
  const usd = (prefix * price.cacheWrite + prefix * (prompts.length - 1) * price.cacheRead + own * price.input + outputTokens * price.output) / 1_000_000;
  return {
    sources, context, ...(pdf && { pdf }), questions, skipped,
    estimate: { questions: questions.length, inputTokens: prefix * prompts.length + own, outputTokens, usd },
  };
}

/** The skill names in the LinkedIn export's Skills.csv, as the candidate listed them. */
export function linkedinSkills(linkedin: string): string[] {
  const section = /# Skills\.csv\n([\s\S]*?)(?:\n# |$)/.exec(linkedin)?.[1];
  if (!section) return [];
  return section.split('\n').slice(1).map((line) => line.replace(/^"|"$/g, '').trim()).filter(Boolean);
}

export interface SetupSettings {
  model: string;
  setupEffort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  maxSetupCostUsd: number;
  pricing?: { input: number; output: number; cacheRead: number; cacheWrite: number } | undefined;
}

export interface SetupProposal {
  draft?: ProfileDraft;
  answers: Record<string, unknown>;
  records: Record<string, Parameters<typeof markAiAnswer>[3]>;
}

export interface SetupOptions {
  proposal?: SetupProposal;
  home: HomePaths;
  source: ProfileSource;
  profile: LoadedProfile;
  brief: RoleBrief;
  provider: LlmProvider;
  settings: SetupSettings;
  plan: SetupPlan;
  now?: () => Date;
}

/** What a setup run did: counts and cost only. */
export interface SetupStats {
  profileDrafted: boolean;
  answered: number;
  asked: number;
  neverDraft: number;
  alreadyAnswered: number;
  usd: number;
  capReached: boolean;
}

/**
 * The setup wizard (R56): drafts the role profile (saved as a proposal) and pre-answers the question bank from the
 * candidate's resume (as a PDF), LinkedIn export, profile and the role brief. Every answer is checked like a live one
 * and saved to the role's bank with provenance `ai`, unreviewed, for the candidate's bulk review; answers the bank
 * already holds are never overwritten.
 */
export async function runSetup({ home, source, brief, provider, settings, plan, proposal, now = () => new Date() }: SetupOptions): Promise<SetupStats> {
  const budget: Budget = createBudget({
    home, kind: 'setup', model: settings.model, price: priceOf(settings.model, settings.pricing),
    capUsd: settings.maxSetupCostUsd, billed: provider.kind === 'anthropic', now,
  });
  const base = { instructions: ANSWER_INSTRUCTIONS, context: plan.context, ...(plan.pdf && { pdf: plan.pdf }), effort: settings.setupEffort, maxTokens: MAX_TOKENS };
  const stats: SetupStats = { profileDrafted: false, answered: 0, asked: 0, neverDraft: plan.skipped.neverDraft, alreadyAnswered: plan.skipped.answered, usd: 0, capReached: false };
  const call = async <T>(prompt: string, schema: z.ZodType<T>): Promise<T | undefined> => {
    try {
      const { output, usage } = await provider.structured({ ...base, prompt, schema });
      if (usage) await budget.add(usage);
      return output;
    } catch (error) {
      if (error instanceof LlmError && !FATAL_KINDS.has(error.kind)) return undefined;
      throw error;
    }
  };

  const drafted = await call(`${PROFILE_INSTRUCTIONS}\n\n${briefBlock(brief)}`, profileDraftSchema);
  if (drafted && drafted.confidence !== 'low' && source.kind === 'role') {
    const cited = verifiedQuotes(drafted.sources, plan.sources);
    const all = Object.values(plan.sources);
    const fine = (text: string) => !unsupportedClaims({ answer: text, sources: all, allowed: [brief.title], now: now() }).length;
    const haystack = normalizeForQuote(all.join('\n'));
    const skills = drafted.skills.map((skill) => skill.trim()).filter((skill) => skill && haystack.includes(normalizeForQuote(skill)));
    const draft: ProfileDraft = {
      version: 1, createdAt: now().toISOString(), model: settings.model, skills, sources: cited,
      ...(cited.length && fine(drafted.headline) && drafted.headline.trim() && { headline: drafted.headline.trim().slice(0, 200) }),
      ...(cited.length && fine(drafted.summary) && drafted.summary.trim() && { summary: drafted.summary.trim().slice(0, 2000) }),
    };
    if (draft.headline || draft.summary || draft.skills.length) {
      if (proposal) proposal.draft = draft;
      else await writeFileAtomic(profileDraftPath(source), `${JSON.stringify(draft, null, 2)}\n`);
      stats.profileDrafted = true;
    }
  }

  const scope = provenanceScope(source);
  for (let start = 0; start < plan.questions.length; start += CHUNK) {
    const chunk = plan.questions.slice(start, start + CHUNK);
    if (!budget.open) {
      stats.capReached = true;
      stats.asked += chunk.length;
      continue;
    }
    const output = await call(chunkPrompt(chunk, brief), chunkSchema(chunk));
    for (const [index, question] of chunk.entries()) {
      const shaped = output?.[`q${index + 1}`];
      const result = shaped ? await checkTypedAnswer(question, shaped as never, plan.sources, undefined, now()) : undefined;
      if (result?.status !== 'answered') {
        stats.asked += 1;
        continue;
      }
      const record: Parameters<typeof markAiAnswer>[3] = {
        at: now().toISOString(), model: settings.model, via: 'setup', sources: result.sources,
        question: { label: question.label, type: question.type, ...(question.options && { options: question.options }) },
        valueHash: valueHash(result.value),
      };
      if (proposal) {
        proposal.answers[question.key] = result.value;
        proposal.records[question.key] = record;
      } else {
        await saveAnswer(source, question.key, result.value);
        await markAiAnswer(home, scope, question.key, record);
      }
      stats.answered += 1;
    }
  }
  stats.usd = budget.usd;
  return stats;
}

export async function readProfileDraft(source: Extract<ProfileSource, { kind: 'role' }>): Promise<ProfileDraft | undefined> {
  const raw = await readPrivateFile(profileDraftPath(source));
  if (raw === undefined) return undefined;
  try {
    return storedDraftSchema.parse(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

/**
 * The candidate's decision on the drafted role profile: accept writes the headline, summary and skills (as given, so
 * an edit is the candidate's own) into the role's profile; reject discards the proposal.
 */
export async function decideProfileDraft(source: Extract<ProfileSource, { kind: 'role' }>, action: 'accept' | 'reject', edits: Partial<Pick<ProfileDraft, 'headline' | 'summary' | 'skills'>> = {}): Promise<void> {
  const draft = await readProfileDraft(source);
  if (!draft) throw new Error('No drafted role profile is waiting');
  if (action === 'accept') {
    const { role } = await readRoleFiles(source.home, source.role);
    const chosen = { ...draft, ...edits };
    await writeRoleFiles(source.home, source.role, {
      role: {
        ...role,
        ...(chosen.headline && { headline: chosen.headline }),
        ...(chosen.summary && { summary: chosen.summary }),
        ...(chosen.skills.length && { skills: chosen.skills }),
      },
    });
  }
  await rm(profileDraftPath(source), { force: true });
}
