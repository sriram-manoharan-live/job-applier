// The board's view model: pure functions over the portal's JSON, no DOM. The page (app.ts) renders what these
// return; unit tests import this file directly. Erasable TypeScript only: the portal strips the types and serves
// it to the browser as is, with no build step.

export interface Summary {
  appId: string;
  ats: string;
  company: string;
  title: string | null;
  jobUrl: string | null;
  status: string;
  /** The role profile the application was filled with (R55), or null. */
  role?: string | null;
  /** How it was last run: a dry run or a real application (SRI-127); null for an entry made elsewhere. */
  mode?: string | null;
  /** Open and filled from an older profile (the portal marks it for a re-fill). */
  profileChanged?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface TimelineEvent {
  type: string;
  at: string;
  source: string;
  status: string;
  ref?: string;
  note?: string;
}

export interface Question {
  key: string;
  label: string;
  type: string;
  required: boolean;
  options?: string[];
}

export interface Screenshot {
  n: number;
  step: string;
}

export interface Lifecycle {
  statuses: readonly string[];
  transitions: Readonly<Record<string, readonly string[]>>;
}

export interface Filters {
  /** Statuses to show; empty means all. */
  statuses: readonly string[];
  /** An ATS to show; empty means all. */
  ats: string;
  /** A role to show; empty means all. */
  role: string;
  text: string;
}

export const NO_FILTERS: Filters = { statuses: [], ats: '', role: '', text: '' };

export interface Column {
  status: string;
  label: string;
  applications: Summary[];
}

export interface Badge {
  kind: 'needs-input' | 'blocked' | 'dry-run' | 'real';
  label: string;
}

export type Route =
  | { view: 'board' }
  | { view: 'table' }
  | { view: 'detail'; appId: string };

const LABELS: Readonly<Record<string, string>> = {
  draft: 'Draft',
  'needs-input': 'Needs input',
  blocked: 'Blocked',
  'at-review': 'At review',
  cancelled: 'Cancelled',
  interrupted: 'Interrupted',
  submitted: 'Submitted',
  confirmed: 'Confirmed',
  assessment: 'Assessment',
  interview: 'Interview',
  offer: 'Offer',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
  'applied-elsewhere': 'Applied elsewhere',
};

const SOURCES: Readonly<Record<string, string>> = { cli: 'CLI', portal: 'Portal', mail: 'Mail', import: 'Import' };

const own = (table: Readonly<Record<string, string>>, key: string): string | undefined =>
  Object.hasOwn(table, key) ? table[key] : undefined;

export const statusLabel = (status: string): string => own(LABELS, status) ?? status;
export const sourceLabel = (source: string): string => own(SOURCES, source) ?? source;

/** Newest first; equal times keep their order. */
const byUpdated = (a: Summary, b: Summary): number => b.updatedAt.localeCompare(a.updatedAt);

/** Whether an application passes every filter. Text matches company, title, ATS or role, ignoring case. */
export function matches(application: Summary, filters: Filters): boolean {
  if (filters.statuses.length && !filters.statuses.includes(application.status)) return false;
  if (filters.ats && application.ats !== filters.ats) return false;
  if (filters.role && application.role !== filters.role) return false;
  const text = filters.text.trim().toLowerCase();
  if (!text) return true;
  return [application.company, application.title ?? '', application.ats, application.role ?? ''].some((field) => field.toLowerCase().includes(text));
}

export const filterApplications = (applications: readonly Summary[], filters: Filters): Summary[] =>
  applications.filter((application) => matches(application, filters)).sort(byUpdated);

/** One column per lifecycle status, in lifecycle order, empty ones kept; each column newest first. */
export function groupByStatus(applications: readonly Summary[], statuses: readonly string[]): Column[] {
  const buckets = new Map<string, Summary[]>(statuses.map((status) => [status, []]));
  for (const application of applications) buckets.get(application.status)?.push(application);
  return statuses.map((status) => ({ status, label: statusLabel(status), applications: buckets.get(status)!.sort(byUpdated) }));
}

/** How many applications each status has. */
export function statusCounts(applications: readonly Summary[], statuses: readonly string[]): Record<string, number> {
  const counts: Record<string, number> = Object.fromEntries(statuses.map((status) => [status, 0]));
  for (const { status } of applications) if (Object.hasOwn(counts, status)) counts[status]! += 1;
  return counts;
}

/** The ATS names present, sorted, for the ATS filter. */
export const atsOptions = (applications: readonly Summary[]): string[] =>
  [...new Set(applications.map(({ ats }) => ats))].sort();

/** The roles present, sorted, for the role filter. */
export const roleOptions = (applications: readonly Summary[]): string[] =>
  [...new Set(applications.flatMap(({ role }) => role ? [role] : []))].sort();

/** What a card flags: the candidate has to answer something, or the run is stuck. */
export function badgesFor(application: Pick<Summary, 'status' | 'mode'>): Badge[] {
  const badges: Badge[] = [];
  if (application.mode === 'dry-run') badges.push({ kind: 'dry-run', label: 'Dry run' });
  if (application.mode === 'live') badges.push({ kind: 'real', label: 'Real' });
  if (application.status === 'needs-input') badges.push({ kind: 'needs-input', label: 'Needs input' });
  if (application.status === 'blocked') badges.push({ kind: 'blocked', label: 'Blocked' });
  return badges;
}

/** The statuses the "mark" action offers. Withdrawing has its own action, so it is not among them. */
const movesFrom = (status: string, lifecycle: Lifecycle): readonly string[] =>
  Object.hasOwn(lifecycle.transitions, status) ? lifecycle.transitions[status]! : [];

/** Withdraw has its own control; a cancelled or interrupted run is recorded by the run itself, not chosen by hand. */
const NOT_A_MOVE: readonly string[] = ['withdrawn', 'cancelled', 'interrupted'];

export const allowedMoves = (status: string, lifecycle: Lifecycle): string[] =>
  movesFrom(status, lifecycle).filter((next) => !NOT_A_MOVE.includes(next));

export const canWithdraw = (status: string, lifecycle: Lifecycle): boolean => movesFrom(status, lifecycle).includes('withdrawn');

/** The statuses of an application that is still being filled in, so stored progress may resume. */
const RESUMABLE: readonly string[] = ['draft', 'needs-input', 'blocked', 'at-review', 'cancelled', 'interrupted'];

/** Resume is offered only for unfinished progress on an application nobody has closed or sent. */
export const canResume = (status: string, progress: { finished: boolean } | null): boolean =>
  progress !== null && !progress.finished && RESUMABLE.includes(status);

export interface TimelineItem {
  at: string;
  when: string;
  source: string;
  status: string;
  text: string;
}

/** The event timeline, newest first, each with a readable source and status. */
export function timelineItems(events: readonly TimelineEvent[]): TimelineItem[] {
  return events.map((event, index) => ({ event, index }))
    .sort((a, b) => b.event.at.localeCompare(a.event.at) || b.index - a.index)
    .map(({ event }) => ({
      at: event.at,
      when: formatWhen(event.at),
      source: sourceLabel(event.source),
      status: statusLabel(event.status),
      text: event.note ? `${event.type}: ${event.note}` : event.type,
    }));
}

export interface ScreenshotItem {
  n: number;
  src: string;
  alt: string;
}

export const screenshotItems = (appId: string, screenshots: readonly Screenshot[]): ScreenshotItem[] =>
  screenshots.map(({ n, step }) => ({
    n,
    src: `/api/applications/${encodeURIComponent(appId)}/screenshots/${n}`,
    alt: `Step ${n}: ${step.replaceAll(/[-_]/g, ' ')}`,
  }));

export interface QuestionItem {
  key: string;
  label: string;
  detail: string;
}

export const pendingItems = (questions: readonly Question[]): QuestionItem[] =>
  questions.map(({ key, label, type, required, options }) => ({
    key,
    label,
    detail: [required ? 'required' : 'optional', type, ...(options?.length ? [`options: ${options.join(', ')}`] : [])].join(' · '),
  }));

/** The job link, only when it is a plain http(s) address: never `javascript:` or `data:`. */
export function safeJobUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : null;
  } catch {
    return null;
  }
}

/** A timestamp as `YYYY-MM-DD HH:MM` UTC; anything unparseable is shown as given. */
export function formatWhen(at: string): string {
  const time = Date.parse(at);
  if (Number.isNaN(time)) return at;
  return new Date(time).toISOString().slice(0, 16).replace('T', ' ');
}

/** Mirrors `appIdSchema` in src/state/schema.ts, which this browser code cannot import (it pulls in zod). */
const APP_ID = /^[0-9a-f]{64}$/;

/** `#/` is the board, `#/table` the table, `#/applications/<id>` one application; anything else is the board. */
export function parseRoute(hash: string): Route {
  const path = hash.replace(/^#/, '');
  if (path === '/table') return { view: 'table' };
  const found = /^\/applications\/([^/]+)$/.exec(path);
  if (found && APP_ID.test(found[1]!)) return { view: 'detail', appId: found[1]! };
  return { view: 'board' };
}

export function routeHref(route: Route): string {
  if (route.view === 'detail') return `#/applications/${route.appId}`;
  return route.view === 'table' ? '#/table' : '#/';
}

interface Position {
  column: number;
  row: number;
}

/**
 * Where an arrow key moves focus on the board. `sizes` is the number of cards in each column. Up and down stay in
 * the column and stop at its ends; left and right go to the nearest column that has cards, keeping the row where
 * it can. Anything else, or nowhere to go, returns undefined.
 */
export function nextFocus(sizes: readonly number[], from: Position, key: string): Position | undefined {
  if (key === 'ArrowUp') return from.row > 0 ? { column: from.column, row: from.row - 1 } : undefined;
  if (key === 'ArrowDown') return from.row < (sizes[from.column] ?? 0) - 1 ? { column: from.column, row: from.row + 1 } : undefined;
  const step = key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0;
  if (!step) return undefined;
  for (let column = from.column + step; column >= 0 && column < sizes.length; column += step) {
    if (sizes[column]! > 0) return { column, row: Math.min(from.row, sizes[column]! - 1) };
  }
  return undefined;
}

/** The one-line summary the live region reads out. */
export function summaryText(shown: number, total: number): string {
  const noun = total === 1 ? 'application' : 'applications';
  return shown === total ? `${total} tracked ${noun}` : `${shown} of ${total} tracked ${noun} shown`;
}

/** The job boards the candidate applies on themselves, with the answer panel (R52). */
export const BOARD_ATS: readonly string[] = ['indeed', 'linkedin', 'ziprecruiter', 'glassdoor', 'dice', 'wellfound'];

/** An application on a job board, not an imported one: it has an answer panel. */
export const hasAnswerPanel = (application: Pick<Summary, 'ats' | 'status'>): boolean =>
  BOARD_ATS.includes(application.ats) && application.status !== 'applied-elsewhere';

export interface AssistField {
  id: string;
  group: string;
  label: string;
  value: string;
  source: string;
  multiline?: boolean;
}

const GROUPS: readonly [string, string][] = [
  ['contact', 'Contact'], ['links', 'Links'], ['work', 'Work and eligibility'], ['documents', 'Resume and cover letter'], ['answers', 'Saved answers'],
];

/** The panel's fields by group, in the order a board's form asks them; empty groups left out. */
export function assistGroups(fields: readonly AssistField[]): { group: string; label: string; fields: AssistField[] }[] {
  const known = new Set(GROUPS.map(([group]) => group));
  return [...GROUPS, ['other', 'Other']]
    .map(([group, label]) => ({ group: group!, label: label!, fields: fields.filter((field) => (known.has(field.group) ? field.group : 'other') === group) }))
    .filter(({ fields: items }) => items.length > 0);
}
