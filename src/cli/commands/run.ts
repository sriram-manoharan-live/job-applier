import type { EngineDeps, Stage } from '../../engine/run.ts';
import type { CommandHandler } from './types.ts';

/** A command that runs the pipeline up to `until`. */
export function createRunCommand(until: Stage, deps: Partial<EngineDeps> = {}): CommandHandler {
  return async (context) => {
    // Loaded on demand: the engine brings in Playwright, which no other command should pay for.
    const { run } = await import('../../engine/run.ts');
    return run(context.args[0]!, {
      until,
      mode: context.mode,
      role: context.role,
      headless: context.options['headless'] === true,
      profile: context.profile,
      io: context.io,
    }, deps);
  };
}
