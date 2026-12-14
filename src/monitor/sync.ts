import { createHash } from 'node:crypto';
import type { MonitorConfig } from '../config/index.ts';
import { addressDomain, senderInDomain, type MailMessage, type MailProvider } from '../email/provider.ts';
import type { Status, Tracker, TrackerEntry } from '../tracker/index.ts';
import { BOARDS, BOARD_NAMES, isBoardName, type BoardName } from '../boards/index.ts';
import { classify, classifyBoardMail, type MailClass } from './classify.ts';
import { companyDomains, matchApplication, senderAddress, type MatchCandidate } from './match.ts';
import { inboxId, MAX_READ_ATTEMPTS, seenKey, SUBJECT_KEPT, type Backlog, type InboxItem, type MonitorStore, type PassCursor } from './store.ts';
import { normalizeSubject, plainText, withoutLinks } from './text.ts';

/** Applications mail can be about: everything the employer has. */
const SENT: ReadonlySet<Status> = new Set(['submitted', 'confirmed', 'assessment', 'interview', 'offer', 'rejected', 'withdrawn', 'applied-elsewhere']);
/** Applications still waiting on the employer: these set how far back a pass looks. */
const OPEN: ReadonlySet<Status> = new Set(['submitted', 'confirmed', 'assessment', 'interview', 'offer', 'applied-elsewhere']);
const DAY_MS = 86_400_000;
/** Refs one search asks for; a backlog is paged back through over several passes. */
export const PASS_LIMIT = 100;
/** Domains per search. */
const MAX_DOMAINS = 100;
/** Moves that cannot be undone, or that matter most: never taken on mail whose sender nobody verified. */
const NEEDS_VERIFIED: ReadonlySet<MailClass> = new Set(['rejected', 'offer']);
/** Rules that only see one word in the subject ("Interviewing tips"): applied only when the subject names the application. */
const BROAD_RULES: ReadonlySet<string> = new Set(['interview.subject', 'assessment.subject']);

export interface SyncDeps {
  provider: MailProvider;
  tracker: Tracker;
  store: MonitorStore;
  settings: MonitorConfig;
  /** The job or requisition ID of each stored application, by appId. */
  jobIds?: () => Promise<ReadonlyMap<string, string>>;
  timeoutMs?: number;
  signal?: AbortSignal;
  now?: () => Date;
}

export interface AppliedMail {
  appId: string;
  class: MailClass;
  status: Status;
  outcome: 'moved' | 'same' | 'refused' | 'duplicate';
}

export interface SyncReport {
  /** Messages looked at in this pass (not seen before). */
  scanned: number;
  applied: AppliedMail[];
  /** New items waiting for the candidate. */
  inboxed: number;
  /** Messages that could not be read or recorded; tried again next pass. */
  failed: number;
  /** The search returned as many messages as one pass takes: older mail in the window may not have been seen. */
  truncated: boolean;
  /** The inbox is full: more mail is waiting, and the window stays until the candidate clears some. */
  inboxFull: boolean;
}

/**
 * A message's identity across passes. Some Gmail reads only carry the thread's ref, so the time tells a thread's
 * later replies apart from the message already handled.
 */
export const messageKey = (message: Pick<MailMessage, 'ref' | 'receivedAt'>): string =>
  `${message.ref.slice(0, 470)}#${Date.parse(message.receivedAt)}`;

const candidateOf = (entry: TrackerEntry, jobIds: ReadonlyMap<string, string>): MatchCandidate => {
  const jobId = jobIds.get(entry.appId);
  return {
    appId: entry.appId, ats: entry.ats, company: entry.company, title: entry.title, jobUrl: entry.jobUrl, status: entry.status,
    ...(jobId === undefined ? {} : { jobId }),
  };
};


/**
 * How the window moves on after a pass. A cut-short search pages back: the next pass looks only at mail older than
 * the oldest message a cut-short search reached (newest first, so everything newer was seen). Once a pass gets to
 * the end of the window, or back past where the last complete pass began, the window moves on to when the first of
 * those passes began. A read that will be tried
 * again holds everything where it is.
 */
function moveOn(
  searches: readonly { refs: readonly string[]; truncated: boolean; oldest?: number }[], reached: ReadonlyMap<string, number>,
  cursor: { syncedThrough?: string; backlog?: Backlog }, started: string, retrying: boolean,
): Pick<PassCursor, 'syncedThrough' | 'backlog'> {
  if (retrying) return {};
  const { backlog } = cursor;
  const done = { syncedThrough: backlog?.startedAt ?? started, backlog: null };
  const cut = searches.filter((search) => search.truncated);
  if (cut.length === 0) return done;
  // Each cut-short search must go on from where it stopped, so the furthest-back point any of them still needs.
  const stops = cut.map((search) => Math.min(search.oldest ?? Number.POSITIVE_INFINITY, ...search.refs.flatMap((ref) => reached.get(ref) ?? [])));
  const next = Math.max(...stops);
  // Back past where the last complete pass began: what is older was searched in full then.
  if (cursor.syncedThrough !== undefined && next < Date.parse(cursor.syncedThrough)) return done;
  // No message dated before the last stop: page back no further rather than loop on the same mail. (Reached times
  // are all older than `before`, so every backlog step goes further back.)
  if (!Number.isFinite(next)) return { backlog: null };
  // One millisecond past the oldest message reads it again (it is already handled). But providers cut at whole seconds
  // and a page of mail from one instant would repeat for ever: when that does not go back past the last step, go
  // to the start of that second instead.
  const last = backlog === undefined ? Number.POSITIVE_INFINITY : Math.ceil(Date.parse(backlog.before) / 1000);
  const further = Math.ceil((next + 1) / 1000) < last;
  const before = further ? next + 1 : Math.floor(next / 1000) * 1000;
  return { backlog: { before: new Date(before).toISOString(), startedAt: backlog?.startedAt ?? started } };
}

/** The job board a sender writes for, by its address's domain (R52). */
const boardSending = (address: string): BoardName | undefined =>
  BOARD_NAMES.find((name) => BOARDS[name].mailDomains.some((domain) => senderInDomain(address, domain)));

/**
 * One pass over the mailbox (R41): ATS and employer mail since the oldest open application, each message classified
 * by rule and linked to an application only when that is clear. A clear class on a clear match is applied (forward
 * only); everything else that names a stage waits in the inbox. Message text is only ever matched against regexes;
 * bodies and links are never kept, and links are never followed.
 */
export async function syncMail(deps: SyncDeps): Promise<SyncReport> {
  const { provider, tracker, store, settings, timeoutMs, signal } = deps;
  const report: SyncReport = { scanned: 0, applied: [], inboxed: 0, failed: 0, truncated: false, inboxFull: false };
  const started = (deps.now ?? (() => new Date()))().toISOString();
  const [listed, jobIds] = await Promise.all([tracker.list(), deps.jobIds ? deps.jobIds() : new Map<string, string>()]);
  const entries = listed.filter((entry) => SENT.has(entry.status));
  const open = entries.filter((entry) => OPEN.has(entry.status));
  if (open.length === 0) {
    await store.record([], []);
    return report;
  }
  const candidates = entries.map((entry) => candidateOf(entry, jobIds));
  const created = new Map(entries.map((entry) => [entry.appId, Date.parse(entry.createdAt)]));
  // R52: a job board's own mail is searched for when an application was made on that board.
  const boardDomains = entries.flatMap((entry) => isBoardName(entry.ats) ? BOARDS[entry.ats].mailDomains : []);
  const domains = [...new Set([...settings.atsSenderDomains, ...candidates.flatMap((candidate) => companyDomains(candidate, settings)), ...boardDomains])];
  const windowStart = Math.min(...open.map((entry) => Date.parse(entry.createdAt))) - DAY_MS;
  // After a complete pass only newer mail needs looking at; a day's overlap covers mail delivered late.
  const scope = createHash('sha256').update(`${provider.id}\n${[...domains].sort().join(',')}`).digest('hex').slice(0, 16);
  const cursor = await store.cursor(scope);
  const since = cursor.syncedThrough === undefined ? windowStart : Math.max(windowStart, Date.parse(cursor.syncedThrough) - DAY_MS);
  const before = cursor.backlog === undefined ? undefined : Date.parse(cursor.backlog.before);

  // One search per chunk of domains, so a long list of employers is never cut short.
  const searches: { refs: readonly string[]; truncated: boolean; oldest?: number }[] = [];
  for (let at = 0; at < domains.length; at += MAX_DOMAINS) {
    const query = { senders: [], senderDomains: domains.slice(at, at + MAX_DOMAINS), since, limit: PASS_LIMIT, ...(before === undefined ? {} : { before }) };
    const refs = await provider.search(query, timeoutMs, signal);
    searches.push({ refs, truncated: refs.more === true || refs.length >= PASS_LIMIT, ...(refs.oldest === undefined ? {} : { oldest: refs.oldest }) });
  }
  report.truncated = searches.some((search) => search.truncated);
  const reader = provider.createReadScope?.() ?? provider;
  const messages = new Map<string, MailMessage>();
  /** Each ref's newest message: how far back a cut-short search reached. */
  const reached = new Map<string, number>();
  const readKeys: string[] = [];
  const failedKeys: string[] = [];
  let blocking = 0;
  for (const ref of new Set(searches.flatMap((search) => search.refs))) {
    try {
      const read = await reader.read(ref, timeoutMs, signal);
      for (const message of read) messages.set(messageKey(message), message);
      // A thread can hold replies newer than the page being read: only the ones inside it say how far back it got.
      const times = read.map((message) => Date.parse(message.receivedAt)).filter((time) => Number.isFinite(time) && (before === undefined || time < before));
      if (times.length > 0) reached.set(ref, Math.max(...times));
      readKeys.push(seenKey(provider.id, ref));
    } catch (error) {
      if (signal?.aborted) throw error;
      report.failed += 1;
      const key = seenKey(provider.id, ref);
      failedKeys.push(key);
      // A ref that keeps failing stops holding the window back once it has had its tries.
      if ((cursor.failures.get(key) ?? 0) + 1 < MAX_READ_ATTEMPTS) blocking += 1;
    }
  }
  const seen = await store.seen([...messages.keys()].map((key) => seenKey(provider.id, key)));
  const handled: string[] = [];
  const items: InboxItem[] = [];
  const fresh = [...messages.values()]
    .filter((message) => !seen.has(seenKey(provider.id, messageKey(message))) && Date.parse(message.receivedAt) >= since)
    .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
  for (const message of fresh) {
    const key = messageKey(message);
    const address = senderAddress(message.sender);
    // The search is coarse (Gmail matches words, threads hold replies): only mail from the domains asked for counts.
    if (domains.some((domain) => senderInDomain(address, domain))) {
      report.scanned += 1;
      const subject = normalizeSubject(message.subject);
      const board = boardSending(address);
      const found = board ? classifyBoardMail(board, subject, plainText(message.body)) : classify(subject, plainText(message.body));
      // Mail older than an application (give or take the day the window allows) cannot be about it: an earlier
      // application's rejection never closes a new one at the same employer.
      const possible = candidates.filter((candidate) => Date.parse(message.receivedAt) >= created.get(candidate.appId)! - DAY_MS);
      const match = matchApplication({ sender: address, subject, ...(message.authenticatedSender === undefined ? {} : { authenticatedSender: message.authenticatedSender }) }, possible, settings);
      if (found.class === 'other') {
        // Nothing to apply or to ask about.
      } else if (match.kind === 'matched' && !found.ambiguous && message.complete !== false && (match.verified || !NEEDS_VERIFIED.has(found.class))
        && (match.named || !BROAD_RULES.has(found.rule!))) {
        try {
          const { entry, outcome } = await tracker.applyMail(match.appId, { ref: key, at: message.receivedAt, class: found.class, rule: found.rule! });
          candidates.find((candidate) => candidate.appId === entry.appId)!.status = entry.status;
          report.applied.push({ appId: entry.appId, class: found.class, status: entry.status, outcome });
        } catch {
          report.failed += 1;
          blocking += 1;
          continue;
        }
      } else {
        const reason = match.kind === 'unmatched' ? (match.reason === 'no-match' ? 'unmatched' : match.reason)
          : match.kind === 'ambiguous' ? 'ambiguous-match'
            // Only part of the body arrived: what the rest says could change the class.
            : found.ambiguous || message.complete === false ? 'ambiguous-class'
              : !match.verified && NEEDS_VERIFIED.has(found.class) ? 'unverified-sender' : 'ambiguous-match';
        items.push({
          id: inboxId(provider.id, key), provider: provider.id, ref: key,
          receivedAt: new Date(message.receivedAt).toISOString(), senderDomain: addressDomain(address).slice(0, 253),
          subject: withoutLinks(subject).slice(0, SUBJECT_KEPT), class: found.class, rule: found.rule!, reason,
          candidates: match.kind === 'matched' ? [match.appId] : match.kind === 'ambiguous' ? match.candidates : [],
        });
      }
    }
    handled.push(seenKey(provider.id, key));
  }
  report.inboxed = items.length;
  report.inboxFull = (await store.record(handled, items, { ...moveOn(searches, reached, cursor, started, blocking > 0), scope, failed: failedKeys, read: readKeys })).full;
  return report;
}

export type InboxAction = { kind: 'assign'; appId: string; status?: string } | { kind: 'confirm' } | { kind: 'dismiss' };

/**
 * The candidate's decision on an inbox item. Assigning or confirming goes through the lifecycle table like `mark`:
 * a move it forbids is refused and the item stays. The item is removed once the tracker has the event.
 */
export async function resolveInboxItem(
  { tracker, store }: Pick<SyncDeps, 'tracker' | 'store'>, id: string, action: InboxAction,
): Promise<{ item: InboxItem; entry?: TrackerEntry }> {
  const item = await store.get(id);
  if (action.kind === 'dismiss') {
    await store.remove(item.id);
    return { item };
  }
  let appId: string;
  let status: string;
  if (action.kind === 'assign') {
    appId = action.appId;
    status = action.status ?? item.class;
  } else {
    if (item.candidates.length !== 1) throw new Error('This message is not linked to one application; use `apply mail assign <id> <appId> [status]`');
    appId = item.candidates[0]!;
    status = item.class;
  }
  if (status === 'other') throw new Error('Say which status this message means: `apply mail assign <id> <appId> <status>`');
  const { entry } = await tracker.applyMail(appId, { ref: item.ref, at: item.receivedAt, class: status, rule: item.rule === undefined ? 'candidate' : `candidate (${item.rule})` }, { strict: true, source: 'cli' });
  await store.remove(item.id);
  return { item, entry };
}
