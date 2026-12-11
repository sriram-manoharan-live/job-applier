import { run, type EngineDeps, type Stage } from '../../engine/run.ts';
import type { LoadedProfile } from '../../profile/index.ts';
import type { CommandHandler } from './types.ts';

/** A command that runs the pipeline up to `until`. */
export function createRunCommand(until: Stage, deps: Partial<EngineDeps> = {}): CommandHandler {
  return (context) => run(context.args[0]!, {
    until,
    mode: context.mode,
    headless: context.options['headless'] === true,
    // The CLI loads profiles with `loadProfile`, which adds the résumé path.
    profile: context.profile as LoadedProfile,
  }, deps);
}
