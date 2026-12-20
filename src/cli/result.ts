import type { BlockedReason, ExitCode, FillSummary, Outcome, PendingQuestion, RunMode } from '../types.ts';
import type { ProfileCheck } from '../profile/check.ts';
import type { ApplicationDetail, ApplicationReport, ApplicationSummary, DraftSummary, ImportSummary } from './commands/types.ts';
import type { TrackerEntry } from '../tracker/index.ts';
import type { AssistOffer } from '../boards/index.ts';
import type { InboxItem, SyncReport } from '../monitor/index.ts';
import { createRedactor } from '../log/index.ts';

export interface CliResult {
  appId: string | null;
  status: Outcome;
  mode: RunMode;
  step: string;
  exitCode: ExitCode;
  pendingQuestions?: PendingQuestion[];
  /** A run's report: filled, AI-answered, pending and left-empty counts, with labels only (R12). */
  fillSummary?: FillSummary;
  blocked?: { reason: BlockedReason; detail: string };
  /** R52: assisted mode is available (blocked) or was started (step `assisted`) for this job board posting. */
  assist?: AssistOffer;
  screenshotDir: string | null;
  applications?: ApplicationSummary[];
  application?: ApplicationDetail;
  pruned?: string[];
  imported?: ImportSummary;
  mail?: { provider: 'gmail' | 'outlook'; connected?: boolean };
  tracked?: Omit<TrackerEntry, 'events'>[];
  trackedApplication?: TrackerEntry;
  roles?: { slug: string; title: string; default: boolean }[];
  mailSync?: SyncReport;
  inbox?: InboxItem[];
  /** `apply draft`: the state of each draft, never its answer or quotes. */
  drafts?: DraftSummary[];
  /** `apply profile check`: statuses and field paths, never a value. */
  profileCheck?: ProfileCheck;
  /** `apply report`: statuses, audit outcomes and local screenshot paths, never a value. */
  report?: ApplicationReport;
}

export const OUTCOME_EXIT_CODE = {
  review: 0,
  'needs-input': 10,
  blocked: 20,
  unsupported: 30,
  error: 1,
} as const satisfies Record<Outcome, ExitCode>;

/** Scrub every result string using the exact values registered with the run logger. */
const CONTRACT_FIELDS = new Set(['status', 'mode', 'type', 'reason', 'class', 'outcome']);
const patterns = createRedactor();
const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function redactText(text: string, redact: (text: string) => string, sensitiveValues: string[]): string {
  let result = redact(text);
  const shortValues = [...new Set(sensitiveValues
    .map((item) => item.normalize('NFC').trim())
    .filter((item) => item.length > 0 && item.length < 3))]
    .sort((a, b) => b.length - a.length);
  if (shortValues.length) {
    const alternatives = shortValues.map((value) => value.split(/\s+/).map(escapeRegExp).join('\\s+')).join('|');
    const token = new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives})(?![\\p{L}\\p{N}])`, 'giu');
    result = result.replace(token, '[REDACTED]');
  }
  return result;
}

export function redactResult<T>(
  value: T,
  redact: (text: string) => string,
  sensitiveValues: string[] = [],
): T {
  const exactValues = new Set(sensitiveValues
    .map((item) => item.normalize('NFC').trim().toLowerCase())
    .filter((item) => item.length > 0));
  const visit = (item: unknown, field?: string): unknown => {
    // These fields carry protocol enums. Their values come from fixed CLI contracts, not free text.
    if (field && CONTRACT_FIELDS.has(field)) return item;
    // A question's options are the page's own text, needed verbatim to answer it, so saved values are not
    // matched against them; anything shaped like an email address or phone number is still hidden.
    if (field === 'options' && Array.isArray(item)) return item.map((child) => patterns.text(child as string));
    if (typeof item === 'string') return exactValues.has(item.normalize('NFC').trim().toLowerCase())
      ? '[REDACTED]'
      : redactText(item, redact, sensitiveValues);
    if (Array.isArray(item)) return item.map((child) => visit(child));
    if (item && typeof item === 'object') {
      return Object.fromEntries(Object.entries(item).map(([key, child]) => [key, visit(child, key)]));
    }
    return item;
  };
  return visit(value) as T;
}
