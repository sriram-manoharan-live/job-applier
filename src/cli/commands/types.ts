import type { BlockedReason, Outcome, PendingQuestion, RunMode } from '../../types.ts';

export interface CommandContext {
  command: string;
  args: string[];
  options: Record<string, string | boolean | undefined>;
  mode: RunMode;
  profilePath: string;
}

export interface CommandOutcome {
  kind: Outcome;
  appId?: string;
  step: string;
  pendingQuestions?: PendingQuestion[];
  blocked?: { reason: BlockedReason; detail: string };
  screenshotDir?: string;
  message?: string;
}

export type CommandHandler = (context: CommandContext) => Promise<CommandOutcome> | CommandOutcome;

export function notImplemented(command: string): CommandHandler {
  return () => ({ kind: 'error', step: command, message: `not implemented: ${command}` });
}

