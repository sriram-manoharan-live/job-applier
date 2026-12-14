import { readAnswersFile, type Answer } from '../../engine/answers.ts';
import type { EngineDeps } from '../../engine/run.ts';
import { ensureHome, homePaths, resolveHomeRoot, type HomePaths } from '../../home/layout.ts';
import { AnswerError } from '../../engine/answers.ts';
import {
  applicationProfileFingerprint, loadFromSource, normalizeQuestionKey, saveAnswer,
} from '../../profile/index.ts';
import { ApplicationStore, resumePoint, type ApplicationState } from '../../state/index.ts';
import { createLineAsker, promptAnswers } from '../prompt.ts';
import { draftFlow, summarize, type DraftCommandDeps } from './draft.ts';
import type { LiveAnswerer } from '../../ai/live.ts';
import { liveAnswererFor, withoutLive, type LiveCommandDeps } from './live.ts';
import type { CommandContext, CommandHandler, CommandOutcome } from './types.ts';

const unanswered = 'Answer these questions to continue: run `apply resume <appId>` on a terminal, ' +
  'or pass --answers <file.json> mapping each question key to its answer.';

async function resume(context: CommandContext, deps: Partial<EngineDeps>, draftDeps: DraftCommandDeps, liveDeps: LiveCommandDeps): Promise<CommandOutcome> {
  const appId = context.args[0]!;
  let answers: Answer[];
  let live: LiveAnswerer | undefined;
  try {
    // R56: with live answers on (and no answers given), the run asks the model first; the candidate gets the rest.
    if (context.options['answers'] === undefined && context.options['draft'] !== true) {
      live = await liveAnswererFor(context, await (deps.home ?? (async () => homePaths(resolveHomeRoot())))(), liveDeps);
    }
    const collected = live ? await checkResumable(context, deps, appId) : await collectAnswers(context, deps, draftDeps, appId);
    // An outcome ends the command before the run.
    if (!Array.isArray(collected)) return collected;
    answers = collected;
    // Hidden from the output before anything can echo them.
    context.protect(answers.flatMap(({ value }) => value).filter((value) => typeof value === 'string'));
    // Checked before the first write, so an unusable key saves nothing.
    if (answers.some(({ key }) => !normalizeQuestionKey(key))) throw new AnswerError('A pending question has no key');
    for (const { key, value } of answers) await saveAnswer(context.profileSource, key, value);
  } catch (error) {
    // Refusals, invalid answers, failed saves and model failures are this application's outcome, not a misuse of the CLI.
    return { kind: 'error', appId, step: 'resume', message: (error as Error).message };
  }
  const profile = answers.length ? await loadFromSource(context.profileSource) : context.profile;
  // Loaded on demand: the engine brings in Playwright, which no other command should pay for.
  const { run } = await import('../../engine/run.ts');
  const outcome = await run(appId, {
    until: 'review',
    resume: true,
    role: context.role,
    mode: context.mode,
    headless: context.options['headless'] === true,
    profile,
    io: context.io,
    source: context.profileSource,
    ...(live && { live }),
  }, deps);
  // What the model could not answer is asked on the terminal, then the run goes on.
  if (live && outcome.kind === 'needs-input' && context.io.isTTY) return resume(withoutLive(context), deps, draftDeps, liveDeps);
  return outcome;
}

/** Live answering collects nothing first; it only refuses an application that cannot be resumed. */
async function checkResumable(context: CommandContext, deps: Partial<EngineDeps>, appId: string): Promise<Answer[] | CommandOutcome> {
  const home = await (deps.home ?? (() => ensureHome(resolveHomeRoot())))();
  const state = await new ApplicationStore(home).load(appId);
  if (!state) return { kind: 'error', step: 'resume', message: 'No stored application has that ID' };
  resumePoint(state, await (deps.fingerprint ?? applicationProfileFingerprint)(context.profile), context.mode);
  return [];
}

/** The answers to save before the run, or the outcome that stops the command short of it. */
async function collectAnswers(
  context: CommandContext, deps: Partial<EngineDeps>, draftDeps: DraftCommandDeps, appId: string,
): Promise<Answer[] | CommandOutcome> {
  const home = await (deps.home ?? (() => ensureHome(resolveHomeRoot())))();
  const state = await new ApplicationStore(home).load(appId);
  if (!state) return { kind: 'error', step: 'resume', message: 'No stored application has that ID' };
  // Refuse before asking anything the run would then be unable to use.
  const fingerprint = await (deps.fingerprint ?? applicationProfileFingerprint)(context.profile);
  const step = resumePoint(state, fingerprint, context.mode);
  const file = context.options['answers'];
  // Every pending question is asked, even one the profile answers: the driver could not use that answer.
  const questions = state.pendingQuestions;
  if (typeof file === 'string') {
    if (!questions.length) {
      return { kind: 'error', appId, step: 'resume', message: 'No questions are pending: resume without --answers.' };
    }
    return readAnswersFile(file, questions);
  }
  if (!questions.length) return [];
  if (context.options['draft'] === true) return withDrafts(context, draftDeps, home, state, step);
  if (!context.io.isTTY) {
    return { kind: 'needs-input', appId, step, pendingQuestions: questions, message: unanswered };
  }
  return promptAnswers(questions, context.io);
}

/**
 * `--draft` (R46): drafts answers, lets the candidate decide on each, and asks on the terminal for the rest. Only the
 * answers the candidate approved or typed are used; without a terminal, the run waits until every required one is.
 */
async function withDrafts(
  context: CommandContext, draftDeps: DraftCommandDeps, home: HomePaths, state: ApplicationState, step: string,
): Promise<Answer[] | CommandOutcome> {
  // One reader for the drafts and the questions after them, so pasted lines are not lost between the two.
  const asker = context.io.isTTY ? createLineAsker(context.io) : undefined;
  try {
    // A model failure ends the command like any other failure to collect answers.
    const { drafts } = await draftFlow(context, draftDeps, home, state, asker);
    const answers: Answer[] = drafts.flatMap(({ key, status, value }) =>
      (status === 'accepted' || status === 'edited') && value !== undefined ? [{ key, value }] : []);
    const rest = state.pendingQuestions.filter(({ key }) => !answers.some((answer) => answer.key === key));
    if (!rest.length) return answers;
    if (asker) return [...answers, ...await promptAnswers(rest, context.io, asker)];
    if (rest.every(({ required }) => !required)) return answers;
    return {
      kind: 'needs-input', appId: state.appId, step, pendingQuestions: state.pendingQuestions, drafts: drafts.map(summarize),
      message: 'Some answers still need you: decide on the drafts with `apply draft <appId>` on a terminal or in `apply portal`, then resume.',
    };
  } finally {
    asker?.close();
  }
}

export function createResumeCommand(deps: Partial<EngineDeps> = {}, draftDeps: DraftCommandDeps = {}, liveDeps: LiveCommandDeps = {}): CommandHandler {
  return (context) => resume(context, deps, draftDeps, liveDeps);
}

export const resumeCommand = createResumeCommand();
