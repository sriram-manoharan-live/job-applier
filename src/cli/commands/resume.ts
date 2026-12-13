import { readAnswersFile, type Answer } from '../../engine/answers.ts';
import type { EngineDeps } from '../../engine/run.ts';
import { ensureHome, resolveHomeRoot } from '../../home/layout.ts';
import { AnswerError } from '../../engine/answers.ts';
import {
  applicationProfileFingerprint, loadFromSource, normalizeQuestionKey, saveAnswer,
} from '../../profile/index.ts';
import { ApplicationStore, resumePoint } from '../../state/index.ts';
import { promptAnswers } from '../prompt.ts';
import type { CommandContext, CommandHandler, CommandOutcome } from './types.ts';

const unanswered = 'Answer these questions to continue: run `apply resume <appId>` on a terminal, ' +
  'or pass --answers <file.json> mapping each question key to its answer.';

async function resume(context: CommandContext, deps: Partial<EngineDeps>): Promise<CommandOutcome> {
  const appId = context.args[0]!;
  let answers: Answer[];
  try {
    const collected = await collectAnswers(context, deps, appId);
    // An outcome ends the command before the run.
    if (!Array.isArray(collected)) return collected;
    answers = collected;
    // Hidden from the output before anything can echo them.
    context.protect(answers.flatMap(({ value }) => value).filter((value) => typeof value === 'string'));
    // Checked before the first write, so an unusable key saves nothing.
    if (answers.some(({ key }) => !normalizeQuestionKey(key))) throw new AnswerError('A pending question has no key');
    for (const { key, value } of answers) await saveAnswer(context.profileSource, key, value);
  } catch (error) {
    // Refusals, invalid answers and failed saves are this application's outcome, not a misuse of the CLI.
    return { kind: 'error', appId, step: 'resume', message: (error as Error).message };
  }
  const profile = answers.length ? await loadFromSource(context.profileSource) : context.profile;
  // Loaded on demand: the engine brings in Playwright, which no other command should pay for.
  const { run } = await import('../../engine/run.ts');
  return run(appId, {
    until: 'review',
    resume: true,
    role: context.role,
    mode: context.mode,
    headless: context.options['headless'] === true,
    profile,
    io: context.io,
  }, deps);
}

/** The answers to save before the run, or the outcome that stops the command short of it. */
async function collectAnswers(
  context: CommandContext, deps: Partial<EngineDeps>, appId: string,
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
  if (!context.io.isTTY) {
    return { kind: 'needs-input', appId, step, pendingQuestions: questions, message: unanswered };
  }
  return promptAnswers(questions, context.io);
}

export function createResumeCommand(deps: Partial<EngineDeps> = {}): CommandHandler {
  return (context) => resume(context, deps);
}

export const resumeCommand = createResumeCommand();
