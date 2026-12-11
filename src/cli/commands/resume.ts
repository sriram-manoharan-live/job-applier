import { readAnswersFile, type Answer } from '../../engine/answers.ts';
import type { EngineDeps } from '../../engine/run.ts';
import { ensureHome, resolveHomeRoot } from '../../home/layout.ts';
import { matchQuestion } from '../../fill/match/question.ts';
import { applicationProfileFingerprint, loadProfile, saveAnswer, type LoadedProfile } from '../../profile/index.ts';
import { ApplicationStore, resumePoint } from '../../state/index.ts';
import { promptAnswers } from '../prompt.ts';
import type { PendingQuestion } from '../../types.ts';
import type { CommandContext, CommandHandler, CommandOutcome } from './types.ts';

const unanswered = 'Answer these questions to continue: run `apply resume <appId>` on a terminal, ' +
  'or pass --answers <file.json> mapping each question key to its answer.';

/** A question the profile can already fill, e.g. one answered by a resume whose run then stopped early. */
const answered = (question: PendingQuestion, profile: LoadedProfile) =>
  ['answer', 'path'].includes(matchQuestion(question.key, profile).kind);

async function resume(context: CommandContext, deps: Partial<EngineDeps>): Promise<CommandOutcome> {
  const appId = context.args[0]!;
  let answers: Answer[];
  try {
    answers = await collectAnswers(context, deps, appId);
  } catch (error) {
    // Refusals and invalid answers are this application's outcome, not a misuse of the CLI.
    if (error instanceof Outcome) return error.outcome;
    return { kind: 'error', appId, step: 'resume', message: (error as Error).message };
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

/** Carries an outcome out of `collectAnswers` that ends the command before the run. */
class Outcome extends Error {
  readonly outcome: CommandOutcome;

  constructor(outcome: CommandOutcome) {
    super(outcome.message);
    this.outcome = outcome;
  }
}

async function collectAnswers(context: CommandContext, deps: Partial<EngineDeps>, appId: string): Promise<Answer[]> {
  const home = await (deps.home ?? (() => ensureHome(resolveHomeRoot())))();
  const state = await new ApplicationStore(home).load(appId);
  if (!state) throw new Outcome({ kind: 'error', step: 'resume', message: 'No stored application has that ID' });
  // Refuse before asking anything the run would then be unable to use.
  const fingerprint = await (deps.fingerprint ?? applicationProfileFingerprint)(context.profile);
  const step = resumePoint(state, fingerprint, context.mode);
  const file = context.options['answers'];
  const questions = state.pendingQuestions.filter((question) => !answered(question, context.profile));
  let answers: Answer[] = [];
  if (typeof file === 'string') {
    if (!state.pendingQuestions.length) {
      throw new Outcome({ kind: 'error', appId, step: 'resume', message: 'No questions are pending: resume without --answers.' });
    }
    if (questions.length) answers = await readAnswersFile(file, questions);
  } else if (questions.length) {
    if (!context.io.isTTY) {
      throw new Outcome({ kind: 'needs-input', appId, step, pendingQuestions: questions, message: unanswered });
    }
    answers = await promptAnswers(questions, context.io);
  }
  return answers;
}

export function createResumeCommand(deps: Partial<EngineDeps> = {}): CommandHandler {
  return (context) => resume(context, deps);
}

export const resumeCommand = createResumeCommand();
