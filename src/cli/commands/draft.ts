import { loadConfig, type LlmSettings } from '../../config/config.ts';
import {
  currentDrafts, decideDraft, DraftDecisionError, formatUsd, planDrafts, priceOf, readDrafts, runDrafts, undrafted,
  type Draft, type DraftAction,
} from '../../draft/index.ts';
import type { AnswerValue } from '../../engine/answers.ts';
import { ensureHome, resolveHomeRoot, type HomePaths } from '../../home/layout.ts';
import { createProvider, LlmError, type LlmProvider } from '../../llm/index.ts';
import { ApplicationStore, type ApplicationState } from '../../state/index.ts';
import type { PendingQuestion } from '../../types.ts';
import { chosen, createLineAsker, describe, plain, type LineAsker } from '../prompt.ts';
import type { CommandContext, CommandHandler, CommandIo, CommandOutcome, DraftSummary } from './types.ts';

export interface DraftCommandDeps {
  home?: () => Promise<HomePaths>;
  /** The model provider; by default the one config.json (or `--provider`) names. */
  provider?: (settings: LlmSettings) => LlmProvider;
  now?: () => Date;
  clock?: () => number;
}

const ATTEMPTS = 3;
const SOURCE_NAMES = { profile: 'your profile', answers: 'your saved answers', resume: 'your resume', linkedin: 'your LinkedIn export' } as const;

const shown = (value: AnswerValue): string =>
  plain(Array.isArray(value) ? value.join(', ') : typeof value === 'boolean' ? (value ? 'yes' : 'no') : value);

/** What `--json` reports about a draft: its state, never the answer or a quote. */
export const summarize = ({ key, status, confidence, category, sources }: Draft): DraftSummary =>
  ({ key, status, ...(confidence && { confidence }), ...(category && { category }), sources: sources.length });

/** Asks for the candidate's own answer until it is valid, and saves it as an edit. */
async function typeAnswer(ask: (prompt: string) => Promise<string | undefined>, io: CommandIo, question: PendingQuestion, decide: (action: DraftAction, value?: unknown) => Promise<Draft>): Promise<Draft | undefined> {
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const line = await ask(describe(question));
    if (line === undefined) return undefined;
    if (!line.trim() && !question.required) return undefined;
    try {
      return await decide('edit', chosen(question, line));
    } catch (error) {
      if (!(error instanceof DraftDecisionError)) throw error;
      io.output.write(`${error.message}\n`);
    }
  }
  return undefined;
}

/**
 * Shows each draft with its sources on the terminal and asks the candidate: accept, edit, reject or skip. A question
 * the model did not draft can be answered here. Every decision is saved as it is made.
 */
async function reviewOnTerminal(drafts: readonly Draft[], questions: readonly PendingQuestion[], io: CommandIo, asker: LineAsker, decide: (key: string, action: DraftAction, value?: unknown) => Promise<Draft>): Promise<void> {
  for (const [index, draft] of drafts.entries()) {
    if (draft.status === 'accepted' || draft.status === 'edited') continue;
    const question = questions.find(({ key }) => key === draft.key)!;
    const decideThis = (action: DraftAction, value?: unknown) => decide(draft.key, action, value);
    io.output.write(`\n${index + 1}. ${plain(question.label)}${question.required ? ' (required)' : ''}\n`);
    if (draft.status !== 'drafted') {
      io.output.write(`   ${plain(draft.reason)}\n`);
      const answer = (await asker.ask('   [t]ype your answer / [s]kip / [q]uit: '))?.trim().toLowerCase();
      if (answer === 'q' || answer === undefined) return;
      if (answer === 't') await typeAnswer(asker.ask, io, question, decideThis);
      continue;
    }
    io.output.write(`   Draft (${draft.confidence} confidence): ${shown(draft.answer!)}\n`);
    for (const { kind, quote } of draft.sources) io.output.write(`     from ${SOURCE_NAMES[kind]}: "${plain(quote)}"\n`);
    if (draft.reason) io.output.write(`   Why: ${plain(draft.reason)}\n`);
    const answer = (await asker.ask('   [a]ccept / [e]dit / [r]eject / [s]kip / [q]uit: '))?.trim().toLowerCase();
    if (answer === 'q' || answer === undefined) return;
    if (answer === 'a') await decideThis('accept');
    else if (answer === 'r') await decideThis('reject');
    else if (answer === 'e') await typeAnswer(asker.ask, io, question, decideThis);
  }
}

/** The keys a `--accept` value names: `all` drafted answers, or a comma-separated list of drafted question keys. */
function acceptedKeys(value: string, drafts: readonly Draft[]): string[] {
  const drafted = drafts.filter(({ status }) => status === 'drafted').map(({ key }) => key);
  if (value === 'all') return drafted;
  const keys = [...new Set(value.split(',').map((key) => key.trim()).filter(Boolean))];
  if (!keys.length || keys.some((key) => !drafted.includes(key))) throw new DraftDecisionError('--accept takes `all` or the keys of drafted answers');
  return keys;
}

export interface FlowResult {
  /** The drafts after the candidate's decisions. */
  drafts: Draft[];
  /** A message to end the command with, when drafting stopped short (no consent, cost over the cap). */
  stopped?: string;
}

/**
 * The whole of `apply draft` for one stored application (R46): plan, show the cost, get consent, draft, then let the
 * candidate decide on each draft. Approved answers go to the answers bank; nothing is filled here.
 */
export async function draftFlow(context: CommandContext, deps: DraftCommandDeps, home: HomePaths, state: ApplicationState, asker?: LineAsker): Promise<FlowResult> {
  const { io, options } = context;
  const store = new ApplicationStore(home);
  const questions = state.pendingQuestions;
  const now = deps.now ?? (() => new Date());
  const todo = await undrafted(store, state.appId, questions);
  if (todo.length) {
    const settings = { ...(await loadConfig(home.root)).llm, ...(typeof options['provider'] === 'string' && { provider: options['provider'] as LlmSettings['provider'] }) };
    const provider = (deps.provider ?? ((chosenSettings) => createProvider(chosenSettings)))(settings);
    const price = priceOf(settings.model, settings.pricing);
    const plan = await planDrafts({ home, profile: context.profile, questions: todo, price });
    const sent = plan.items.filter(({ prompt }) => prompt).length;
    const billed = provider.kind === 'anthropic';
    if (sent) {
      const { inputTokens, outputTokens, usd } = plan.estimate;
      io.output.write(`Drafting ${sent} answer(s) with ${provider.label} from your profile, saved answers${plan.sources.resume ? ', resume' : ''}${plan.sources.linkedin ? ', LinkedIn export' : ''}: `
        + `about ${inputTokens.toLocaleString('en-US')} input and ${outputTokens.toLocaleString('en-US')} output tokens, `
        + `${billed ? `≈ ${formatUsd(usd)} (cap ${formatUsd(settings.maxDraftCostUsd)})` : 'billed to your Claude plan'}.\n`);
      if (billed && usd > settings.maxDraftCostUsd) {
        return { drafts: currentDrafts(await readDrafts(store, state.appId), questions), stopped: `The estimate is over the cap: raise llm.maxDraftCostUsd in config.json to draft these ${sent} answer(s).` };
      }
      if (options['yes'] !== true) {
        const consent = asker ? (await asker.ask('Send these questions and your sources to the model? [y/N]: '))?.trim().toLowerCase() : undefined;
        if (consent !== 'y') return { drafts: currentDrafts(await readDrafts(store, state.appId), questions), stopped: io.isTTY ? 'Nothing was sent.' : 'Nothing was sent: pass --yes to draft without a terminal.' };
      }
    }
    const { stats } = await runDrafts({ plan, provider, store, appId: state.appId, pending: questions, price, capUsd: settings.maxDraftCostUsd, now, ...(deps.clock && { clock: deps.clock }) });
    io.output.write(`Drafted ${stats.drafted}; ${stats.needsCandidate} need you; ${stats.neverDraft} are yours to answer. `
      + `${(stats.usage.input + stats.usage.cacheRead + stats.usage.cacheWrite).toLocaleString('en-US')} input / ${stats.usage.output.toLocaleString('en-US')} output tokens`
      + `${billed ? `, ${formatUsd(stats.usd)}` : ''}, ${(stats.durationMs / 1000).toFixed(1)}s.${stats.capReached ? ' The cost cap stopped the batch early.' : ''}\n`);
  }
  let drafts = currentDrafts(await readDrafts(store, state.appId), questions);
  const decide = (key: string, action: DraftAction, value?: unknown) => decideDraft({
    home, store, appId: state.appId, questions, source: context.profileSource, key, action, value, now,
  });
  if (typeof options['accept'] === 'string') {
    for (const key of acceptedKeys(options['accept'], drafts)) await decide(key, 'accept');
  } else if (asker) {
    await reviewOnTerminal(drafts, questions, io, asker, decide);
  }
  drafts = currentDrafts(await readDrafts(store, state.appId), questions);
  return { drafts };
}

const approved = (drafts: readonly Draft[]) => drafts.filter(({ status }) => status === 'accepted' || status === 'edited');

/** `apply draft <appId>`: drafts answers to the application's pending questions and asks the candidate about each. */
export function createDraftCommand(deps: DraftCommandDeps = {}): CommandHandler {
  return async (context): Promise<CommandOutcome> => {
    const appId = context.args[0]!;
    const home = await (deps.home ?? (() => ensureHome(resolveHomeRoot())))();
    const state = await new ApplicationStore(home).load(appId);
    if (!state) return { kind: 'error', step: 'draft', message: 'No stored application has that ID' };
    if (!state.pendingQuestions.length) return { kind: 'error', appId, step: 'draft', message: 'No questions are pending for this application.' };
    let result: FlowResult;
    // One reader for the whole conversation on a terminal.
    const asker = context.io.isTTY ? createLineAsker(context.io) : undefined;
    try {
      result = await draftFlow(context, deps, home, state, asker);
    } catch (error) {
      if (error instanceof LlmError || error instanceof DraftDecisionError) return { kind: 'error', appId, step: 'draft', message: error.message };
      throw error;
    } finally {
      asker?.close();
    }
    const done = approved(result.drafts).length;
    const open = state.pendingQuestions.length - done;
    return {
      kind: 'needs-input', appId, step: state.currentStep, pendingQuestions: state.pendingQuestions,
      drafts: result.drafts.map(summarize),
      message: [
        ...(result.stopped ? [result.stopped] : []),
        `${done} of ${state.pendingQuestions.length} answer(s) approved and saved to your answers.`,
        open ? 'Decide on the rest with `apply draft <appId>` on a terminal or in `apply portal`, then run `apply resume <appId>`.'
          : 'Run `apply resume <appId>` to fill them and continue to review.',
      ].join('\n'),
    };
  };
}

export const draftCommand = createDraftCommand();
