import type { MockAtsGrant } from '../../browser/mock-ats.ts';
import { aiReview } from '../../ai/gate.ts';
import { ensureHome, resolveHomeRoot, type HomePaths } from '../../home/layout.ts';
import { requestSubmit, socketPath } from '../../submission/channel.ts';
import { expectedCompany, pidAlive, refusal } from '../../submission/gate.ts';
import { ownedLimitFor } from '../../submission/owned.ts';
import { appendAudit, ApplicationStore, type ApplicationState } from '../../state/index.ts';
import { createLineAsker } from '../prompt.ts';
import type { CommandContext, CommandHandler, CommandOutcome } from './types.ts';

export interface SubmitDeps {
  home?: () => Promise<HomePaths>;
  isAlive?: (pid: number) => boolean;
  now?: () => Date;
  /** R32: only the mock ATS harness passes this. */
  mockAts?: MockAtsGrant;
}

const refused = (appId: string, message: string): CommandOutcome => ({ kind: 'blocked', appId, step: 'submit', message });

/** The company name and job ID, from the options or typed on the terminal. */
async function confirmation(
  context: CommandContext, state: ApplicationState, ask: (prompt: string) => Promise<string | undefined>,
): Promise<{ company: string; jobId: string } | string> {
  const { company, 'job-id': jobId } = context.options;
  if (typeof company === 'string' && typeof jobId === 'string') return { company, jobId };
  if (!context.io.isTTY) return 'Pass --company and --job-id, or run this on a terminal to type them.';
  context.io.output.write(`To submit, retype the company name (${expectedCompany(state.target)}) and job ID (${state.target.jobId}).\n`);
  const typed = { company: await ask('Company name: '), jobId: await ask('Job ID: ') };
  return typed.company === undefined || typed.jobId === undefined ? 'Input ended before the confirmation was typed.' : typed as { company: string; jobId: string };
}

/**
 * R17 / Q9. The browser profile is locked by the process holding the review window, so this command
 * only checks what it can, then asks that process to submit. Every refusal is audited.
 */
export function createSubmitCommand(deps: SubmitDeps = {}): CommandHandler {
  const { home = () => ensureHome(resolveHomeRoot()), isAlive = pidAlive, now = () => new Date() } = deps;
  return async (context) => {
    const appId = context.args[0]!;
    const paths = await home();
    const state = await new ApplicationStore(paths).load(appId).catch(() => undefined);
    if (!state) return { kind: 'error', step: 'submit', message: 'No stored application has that ID' };
    const refuse = async (message: string) => {
      await appendAudit(paths, { appId, ats: state.ats, jobId: state.target.jobId, timestamp: now().toISOString(), outcome: 'blocked' });
      return refused(appId, message);
    };
    const owned = await ownedLimitFor(context.profile, context.profileSource, paths);
    const why = refusal({
      profile: context.profile, mode: context.mode, state, isAlive, ai: await aiReview(paths, state),
      ...(deps.mockAts && { mock: deps.mockAts }), ...(owned && { owned }),
    });
    if (why) return refuse(why);
    const asker = context.io.isTTY ? createLineAsker(context.io) : undefined;
    try {
      const ask = asker?.ask ?? (async () => undefined);
      const confirmed = await confirmation(context, state, ask);
      if (typeof confirmed === 'string') return refuse(confirmed);
      const outcome = await requestSubmit(
        socketPath(paths.root, appId), { ...confirmed, ...(state.session && { sessionId: state.session.id }) }, ask,
      );
      // Nothing listening: the window that reached review is gone.
      if (!outcome) return refuse('No review session is open for this application. Run it again and submit from its review window.');
      return { ...outcome, appId };
    } finally {
      asker?.close();
    }
  };
}

export const submitCommand = createSubmitCommand();
