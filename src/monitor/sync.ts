import type { MonitorConfig } from '../config/index.ts';
import { senderInDomain, type MailMessage, type MailProvider } from '../email/provider.ts';
import type { Status, Tracker, TrackerEntry } from '../tracker/index.ts';
import { classify, type MailClass } from './classify.ts';
import { companyDomains, matchApplication, senderAddress, type MatchCandidate } from './match.ts';
import { inboxId, seenKey, SUBJECT_KEPT, type InboxItem, type MonitorStore } from './store.ts';
import { normalizeSubject, plainText, withoutLinks } from './text.ts';

/** Applications mail can be about: everything the employer has. */
const SENT: ReadonlySet<Status> = new Set(['submitted', 'confirmed', 'assessment', 'interview', 'offer', 'rejected', 'withdrawn', 'applied-elsewhere']);
/** Applications still waiting on the employer: these set how far back a pass looks. */
const OPEN: ReadonlySet<Status> = new Set(['submitted', 'confirmed', 'assessment', 'interview', 'offer', 'applied-elsewhere']);
const DAY_MS = 86_400_000;
/** Refs one pass asks for; a backlog drains over several passes. */
export const PASS_LIMIT = 100;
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

const domainOf = (address: string): string => address.slice(address.lastIndexOf('@') + 1);

/**
 * One pass over the mailbox (R41): ATS and employer mail since the oldest open application, each message classified
 * by rule and linked to an application only when that is clear. A clear class on a clear match is applied (forward
 * only); everything else that names a stage waits in the inbox. Message text is only ever matched against regexes;
 * bodies and links are never kept, and links are never followed.
 */
export async function syncMail(deps: SyncDeps): Promise<SyncReport> {
  const { provider, tracker, store, settings, timeoutMs, signal } = deps;
  const report: SyncReport = { scanned: 0, applied: [], inboxed: 0, failed: 0, truncated: false };
  const started = (deps.now ?? (() => new Date()))().toISOString();
  const entries = (await tracker.list()).filter((entry) => SENT.has(entry.status));
  const open = entries.filter((entry) => OPEN.has(entry.status));
  if (open.length === 0) {
    await store.record([], []);
    return report;
  }
  const jobIds = deps.jobIds ? await deps.jobIds() : new Map<string, string>();
  const candidates = entries.map((entry) => candidateOf(entry, jobIds));
  const domains = [...new Set([...settings.atsSenderDomains, ...candidates.flatMap((candidate) => companyDomains(candidate, settings))])]
    .slice(0, MAX_DOMAINS);
  const windowStart = Math.min(...open.map((entry) => Date.parse(entry.createdAt))) - DAY_MS;
  // After a complete pass only newer mail needs looking at; a day's overlap covers mail delivered late.
  const syncedThrough = await store.syncedThrough();
  const since = syncedThrough === undefined ? windowStart : Math.max(windowStart, Date.parse(syncedThrough) - DAY_MS);

  const refs = await provider.search({ senders: [], senderDomains: domains, since, limit: PASS_LIMIT }, timeoutMs, signal);
  report.truncated = refs.length >= PASS_LIMIT;
  const reader = provider.createReadScope?.() ?? provider;
  const messages = new Map<string, MailMessage>();
  for (const ref of refs) {
    try {
      for (const message of await reader.read(ref, timeoutMs, signal)) messages.set(messageKey(message), message);
    } catch (error) {
      if (signal?.aborted) throw error;
      report.failed += 1;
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
      const found = classify(subject, plainText(message.body));
      const match = matchApplication({ sender: address, subject, ...(message.authenticatedSender === undefined ? {} : { authenticatedSender: message.authenticatedSender }) }, candidates, settings);
      if (found.class === 'other') {
        // Nothing to apply or to ask about.
      } else if (match.kind === 'matched' && !found.ambiguous && (match.verified || !NEEDS_VERIFIED.has(found.class))
        && (match.named || !BROAD_RULES.has(found.rule!))) {
        try {
          const { entry, outcome } = await tracker.applyMail(match.appId, { ref: key, at: message.receivedAt, class: found.class, rule: found.rule! });
          candidates.find((candidate) => candidate.appId === entry.appId)!.status = entry.status;
          report.applied.push({ appId: entry.appId, class: found.class, status: entry.status, outcome });
        } catch {
          report.failed += 1;
          continue;
        }
      } else {
        const reason = match.kind === 'unmatched' ? (match.reason === 'no-match' ? 'unmatched' : match.reason)
          : match.kind === 'ambiguous' ? 'ambiguous-match'
            : found.ambiguous ? 'ambiguous-class'
              : !match.verified && NEEDS_VERIFIED.has(found.class) ? 'unverified-sender' : 'ambiguous-match';
        items.push({
          id: inboxId(provider.id, key), provider: provider.id, ref: key,
          receivedAt: new Date(message.receivedAt).toISOString(), senderDomain: domainOf(address).slice(0, 253),
          subject: withoutLinks(subject).slice(0, SUBJECT_KEPT), class: found.class, rule: found.rule!, reason,
          candidates: match.kind === 'matched' ? [match.appId] : match.kind === 'ambiguous' ? match.candidates : [],
        });
      }
    }
    handled.push(seenKey(provider.id, key));
  }
  report.inboxed = items.length;
  // The window only moves on once a pass saw everything in it.
  await store.record(handled, items, report.truncated || report.failed > 0 ? undefined : started);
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
  const { entry } = await tracker.applyMail(appId, { ref: item.ref, at: item.receivedAt, class: status, rule: 'candidate' }, { strict: true, source: 'cli' });
  await store.remove(item.id);
  return { item, entry };
}
