import type { EngineDeps, Stage } from '../../engine/run.ts';
import { homePaths, resolveHomeRoot } from '../../home/layout.ts';
import type { DraftCommandDeps } from './draft.ts';
import { liveAnswererFor, withoutLive, type LiveCommandDeps } from './live.ts';
import { offerAssistedMode, type AssistDeps } from './assist.ts';
import type { CommandHandler } from './types.ts';

/**
 * A command that runs the pipeline up to `until`. With `--draft` (R46), a run that stops at needs-input drafts answers
 * for the candidate to decide on, then resumes with the approved ones, as `apply resume <appId> --draft` does.
 */
export function createRunCommand(until: Stage, deps: Partial<EngineDeps> = {}, draftDeps: DraftCommandDeps = {}, liveDeps: LiveCommandDeps = {}, assistDeps: AssistDeps = {}): CommandHandler {
  return async (context) => {
    // Loaded on demand: the engine brings in Playwright, which no other command should pay for.
    const { run } = await import('../../engine/run.ts');
    // R56: questions the profile cannot answer go to the model first; what it leaves is asked as before.
    const live = await liveAnswererFor(context, await (deps.home ?? (async () => homePaths(resolveHomeRoot())))(), liveDeps);
    const outcome = await run(context.args[0]!, {
      until,
      mode: context.mode,
      role: context.role,
      headless: context.options['headless'] === true,
      profile: context.profile,
      io: context.io,
      source: context.profileSource,
      ...(live && { live }),
    }, deps);
    // R52: a job board's own apply flow: the candidate may apply there themselves, with the answer panel.
    if (outcome.kind === 'blocked') return offerAssistedMode(context, outcome, { ...(deps.home && { home: deps.home }), ...assistDeps });
    if (outcome.kind !== 'needs-input' || !outcome.appId) return outcome;
    const { createResumeCommand } = await import('./resume.ts');
    if (context.options['draft'] === true) return createResumeCommand(deps, draftDeps, liveDeps)({ ...withoutLive(context), args: [outcome.appId] });
    // What the model could not answer is asked on the terminal, then the run goes on.
    if (live && context.io.isTTY) return createResumeCommand(deps, draftDeps, liveDeps)({ ...withoutLive(context), args: [outcome.appId] });
    return outcome;
  };
}
