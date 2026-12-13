import type { EngineDeps, Stage } from '../../engine/run.ts';
import type { DraftCommandDeps } from './draft.ts';
import type { CommandHandler } from './types.ts';

/**
 * A command that runs the pipeline up to `until`. With `--draft` (R46), a run that stops at needs-input drafts answers
 * for the candidate to decide on, then resumes with the approved ones, as `apply resume <appId> --draft` does.
 */
export function createRunCommand(until: Stage, deps: Partial<EngineDeps> = {}, draftDeps: DraftCommandDeps = {}): CommandHandler {
  return async (context) => {
    // Loaded on demand: the engine brings in Playwright, which no other command should pay for.
    const { run } = await import('../../engine/run.ts');
    const outcome = await run(context.args[0]!, {
      until,
      mode: context.mode,
      role: context.role,
      headless: context.options['headless'] === true,
      profile: context.profile,
      io: context.io,
    }, deps);
    if (context.options['draft'] !== true || outcome.kind !== 'needs-input' || !outcome.appId) return outcome;
    const { createResumeCommand } = await import('./resume.ts');
    return createResumeCommand(deps, draftDeps)({ ...context, args: [outcome.appId] });
  };
}
