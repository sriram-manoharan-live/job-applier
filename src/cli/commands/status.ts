import { ensureHome, resolveHomeRoot, type HomePaths } from '../../home/layout.ts';
import { ApplicationStore, type ApplicationState } from '../../state/index.ts';
import type { ApplicationDetail, ApplicationSummary, CommandHandler, CommandOutcome } from './types.ts';

const describeResult = (result: ApplicationSummary['lastResult']) => result ? `${result.status} at ${result.step}` : 'no result';

function summary({ appId, state }: { appId: string; state?: ApplicationState }): ApplicationSummary {
  if (!state) return { appId, invalid: true };
  const { ats, target: { jobId }, currentStep, lastResult, finished, updatedAt } = state;
  return { appId, ats, jobId, currentStep, lastResult, finished, updatedAt };
}

function list(applications: ApplicationSummary[]): CommandOutcome {
  const lines = applications.map((item) => item.invalid
    ? `${item.appId}  unreadable state`
    : `${item.appId}  ${item.ats} ${item.jobId}  step ${item.currentStep}  ${describeResult(item.lastResult!)}`);
  return { kind: 'review', step: 'status', applications, message: lines.join('\n') || 'No applications yet.' };
}

function detail(state: ApplicationState): CommandOutcome {
  const { appId, ats, target: { jobId }, mode, currentStep, completedSteps, fields, pendingQuestions } = state;
  const { lastResult, finished, updatedAt } = state;
  const application: ApplicationDetail = {
    appId, ats, jobId, mode, currentStep, completedSteps, fields, pendingQuestions, lastResult, finished, updatedAt,
  };
  const message = [
    `${ats} ${jobId} (${mode}): ${describeResult(lastResult)}`,
    `Current step: ${currentStep}`,
    `Completed steps: ${completedSteps.join(', ') || 'none'}`,
    ...fields.map((field) => `  ${field.step} / ${field.label ?? field.key}: ${field.status}`),
    ...pendingQuestions.map((question) => `  pending: ${question.key} (${question.type})`),
  ].join('\n');
  return { kind: 'review', appId, step: 'status', application, message };
}

export function createStatusCommand(
  home: () => Promise<HomePaths> = () => ensureHome(resolveHomeRoot()),
): CommandHandler {
  return async (context) => {
    const store = new ApplicationStore(await home());
    const [appId] = context.args;
    if (appId === undefined) return list((await store.list()).map(summary));
    const state = await store.load(appId);
    return state ? detail(state) : { kind: 'error', step: 'status', message: 'No stored application has that ID' };
  };
}

export const statusCommand = createStatusCommand();
