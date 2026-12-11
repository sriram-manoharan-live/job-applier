import type { LoadedProfile } from '../../profile/index.ts';
import type { BlockedReason, Outcome, PendingQuestion, RunMode } from '../../types.ts';

export interface CommandContext {
  command: string;
  args: string[];
  options: Record<string, string | boolean | undefined>;
  mode: RunMode;
  profilePath: string;
  profile: LoadedProfile;
}

export interface CommandOutcome {
  kind: Outcome;
  appId?: string;
  step: string;
  pendingQuestions?: PendingQuestion[];
  blocked?: { reason: BlockedReason; detail: string };
  screenshotDir?: string;
  message?: string;
  /** Settles when the browser left open at review is done with; the process stays alive until then. */
  hold?: Promise<void>;
}

export type CommandHandler = (context: CommandContext) => Promise<CommandOutcome> | CommandOutcome;

export function notImplemented(command: string): CommandHandler {
  return () => ({ kind: 'error', step: command, message: `not implemented: ${command}` });
}

