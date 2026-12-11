import { readAnswersFile, type Answer } from '../../engine/answers.ts';
import type { EngineDeps } from '../../engine/run.ts';
import { ensureHome, resolveHomeRoot } from '../../home/layout.ts';
import { applicationProfileFingerprint, loadProfile, saveAnswer } from '../../profile/index.ts';
import { ApplicationStore, resumePoint } from '../../state/index.ts';
import { promptAnswers } from '../prompt.ts';
import type { CommandContext, CommandHandler, CommandOutcome } from './types.ts';

const unanswered = 'Answer these questions to continue: run `apply resume <appId>` on a terminal, ' +
  'or pass --answers <file.json> mapping each question key to its answer.';

async function resume(context: CommandContext, deps: Partial<EngineDeps>): Promise<CommandOutcome> {
  const appId = context.args[0]!;
  const home = await (deps.home ?? (() => ensureHome(resolveHomeRoot())))();
  const state = await new ApplicationStore(home).load(appId);
  if (!state) return { kind: 'error', step: 'resume', message: 'No stored application has that ID' };
  // Refuse before asking anything the run would then be unable to use.
  const fingerprint = await (deps.fingerprint ?? applicationProfileFingerprint)(context.profile);
  const step = resumePoint(state, fingerprint, context.mode);
  const file = context.options['answers'];
  const questions = state.pendingQuestions;
  let answers: Answer[] = [];
  if (typeof file === 'string') {
    if (!questions.length) {
      return { kind: 'error', appId, step: 'resume', message: 'No questions are pending: resume without --answers.' };
    }
    answers = await readAnswersFile(file, questions);
  } else if (questions.length) {
    if (!context.io.isTTY) {
      return { kind: 'needs-input', appId, step, pendingQuestions: questions, message: unanswered };
    }
    answers = await promptAnswers(questions, context.io);
  }
  // Hidden from the output before anything can echo them.
  context.protect(answers.flatMap(({ value }) => value).filter((value) => typeof value === 'string'));
  for (const { key, value } of answers) await saveAnswer(context.profilePath, key, value);
  const profile = answers.length ? await loadProfile(context.profilePath) : context.profile;
  // Loaded on demand: the engine brings in Playwright, which no other command should pay for.
  const { run } = await import('../../engine/run.ts');
  return run(appId, {
    until: 'review',
    resume: true,
    mode: context.mode,
    headless: context.options['headless'] === true,
    profile,
  }, deps);
}

export function createResumeCommand(deps: Partial<EngineDeps> = {}): CommandHandler {
  return (context) => resume(context, deps);
}

export const resumeCommand = createResumeCommand();
