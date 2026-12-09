import type { BlockedReason, ExitCode, Outcome, PendingQuestion } from '../types.ts';

export interface CliResult {
  appId: string | null;
  status: Outcome;
  step: string;
  exitCode: ExitCode;
  pendingQuestions?: PendingQuestion[];
  blocked?: { reason: BlockedReason; detail: string };
  screenshotDir: string | null;
}

export const OUTCOME_EXIT_CODE = {
  review: 0,
  'needs-input': 10,
  blocked: 20,
  unsupported: 30,
  error: 1,
} as const satisfies Record<Outcome, ExitCode>;

/** Scrub every result string using the exact values registered with the run logger. */
export function redactResult<T>(value: T, redact: (text: string) => string): T {
  if (typeof value === 'string') return redact(value) as T;
  if (Array.isArray(value)) return value.map((item) => redactResult(item, redact)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactResult(item, redact)])) as T;
  }
  return value;
}
