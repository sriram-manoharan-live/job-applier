import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { ensureHome, resolveHomeRoot, type HomePaths } from '../../home/layout.ts';
import { ApplicationStore, readAudit, type ApplicationState } from '../../state/index.ts';
import type { ApplicationReport, CommandHandler, CommandOutcome } from './types.ts';

export interface ReportDeps {
  home?: () => Promise<HomePaths>;
}

/** Each step with how many of its fields ended in each status. */
function stepsOf(state: ApplicationState): ApplicationReport['steps'] {
  const names = [...new Set([...state.completedSteps, ...state.fields.map((field) => field.step), state.currentStep])];
  return names.map((step) => {
    const fields: ApplicationReport['steps'][number]['fields'] = {};
    for (const field of state.fields.filter((item) => item.step === step)) fields[field.status] = (fields[field.status] ?? 0) + 1;
    return { step, completed: state.completedSteps.includes(step), fields };
  });
}

const describe = (report: ApplicationReport): string => [
  `${report.ats} (${report.mode}): ${report.status}${report.finished ? ', finished' : ''}`,
  ...report.steps.map(({ step, completed, fields }) =>
    `  ${step}: ${completed ? 'done' : 'open'}${Object.entries(fields).map(([status, count]) => `, ${count} ${status}`).join('')}`),
  ...report.audit.map(({ outcome, by, at }) => `  audit: ${outcome}${by ? ` by ${by}` : ''} at ${at}`),
  ...report.screenshots.map((file) => `  screenshot: ${file}`),
].join('\n');

/**
 * `apply report <appId>`: what the QA record may say about a real application (R34): the ATS, statuses, the audit
 * outcomes and where the screenshots are on this machine. It reads no profile value and carries neither the company,
 * the job's title nor its URL, which can be confidential.
 */
export function createReportCommand({ home = () => ensureHome(resolveHomeRoot()) }: ReportDeps = {}): CommandHandler {
  return async (context): Promise<CommandOutcome> => {
    const paths = await home();
    const store = new ApplicationStore(paths);
    const [appId] = context.args as [string];
    const state = await store.load(appId).catch(() => undefined);
    if (!state) return { kind: 'error', step: 'report', message: 'No stored application has that ID' };
    const directory = store.paths(appId).screenshots;
    const files = (await readdir(directory).catch(() => [] as string[])).filter((name) => name.endsWith('.png')).sort();
    const report: ApplicationReport = {
      appId, ats: state.ats, mode: state.mode,
      status: state.lastResult ? `${state.lastResult.status} at ${state.lastResult.step}` : 'none',
      finished: state.finished,
      steps: stepsOf(state),
      audit: (await readAudit(paths)).filter((entry) => entry.appId === appId)
        .map(({ outcome, by, timestamp }) => ({ outcome, ...(by && { by }), at: timestamp })),
      screenshots: files.map((name) => path.join(directory, name)),
    };
    return { kind: 'review', appId, step: 'report', report, message: describe(report) };
  };
}

export const reportCommand = createReportCommand();
