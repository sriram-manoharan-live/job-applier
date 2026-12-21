import { ensureHome, resolveHomeRoot, type HomePaths } from '../../home/layout.ts';
import { ApplicationStore, openRuns, recoverStale, type ApplicationState } from '../../state/index.ts';
import { Tracker } from '../../tracker/index.ts';
import type { ApplicationDetail, ApplicationSummary, CommandHandler, CommandOutcome } from './types.ts';

const describeResult = (result: ApplicationSummary['lastResult']) => result ? `${result.status} at ${result.step}` : 'no result';

function summary({ appId, state }: { appId: string; state?: ApplicationState }, running: ReadonlySet<string>): ApplicationSummary {
  if (!state) return { appId, invalid: true };
  const { ats, target: { jobId }, currentStep, lastResult, finished, updatedAt } = state;
  return { appId, ats, jobId, currentStep, lastResult, finished, updatedAt, ...(running.has(appId) && { running: true as const }) };
}

const line = (item: ApplicationSummary) => item.invalid
  ? `${item.appId}  unreadable state`
  : `${item.appId}  ${item.ats} ${item.jobId}  step ${item.currentStep}  ${describeResult(item.lastResult)}`;

/** Every application, newest first, after the runs going now (cancel one with `apply cancel <appId>`). */
function list(applications: ApplicationSummary[], atReview: ReadonlySet<string>): CommandOutcome {
  const going = applications.filter((item) => item.running);
  const running = going.length
    ? ['Running now (apply cancel <appId> stops one):', ...going.map((item) => `  ${line(item)}${atReview.has(item.appId) ? '  (window open at review)' : ''}`), '']
    : [];
  const message = [...running, ...applications.map(line)].join('\n') || 'No applications yet.';
  return { kind: 'review', step: 'status', applications, message };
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
    const paths = await home();
    const store = new ApplicationStore(paths);
    const [appId] = context.args;
    if (appId === undefined) {
      // A run whose process is gone is marked interrupted (resumable) first: it is not running.
      const tracker = new Tracker(paths, { applications: store });
      await recoverStale(store, (state) => tracker.recordOutcome(state, 'cli'));
      const { live } = await openRuns(store);
      const running = new Set(live.map((state) => state.appId));
      const atReview = new Set(live.filter((state) => state.session!.reviewReachedAt).map((state) => state.appId));
      return list((await store.list()).map((found) => summary(found, running)), atReview);
    }
    const state = await store.load(appId);
    return state ? detail(state) : { kind: 'error', step: 'status', message: 'No stored application has that ID' };
  };
}

export const statusCommand = createStatusCommand();
