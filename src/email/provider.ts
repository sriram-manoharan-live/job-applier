/** Provider-neutral mail access (R40). Adapters: Gmail through Orca, Outlook through Microsoft Graph. */

export type MailProviderId = "gmail" | "outlook";

/** What to look for. Each adapter translates it into its own query language. */
export interface MailQuery {
  /** Exact sender addresses. A query needs at least one sender or sender domain. */
  senders: readonly string[];
  /** Sender domains: mail from the domain or any subdomain of it (`greenhouse-mail.io`). */
  senderDomains?: readonly string[];
  /** Words the subject must contain. */
  subjectTerms?: readonly string[];
  /** Epoch milliseconds: only mail received after this. A coarse server-side window. */
  since?: number;
  /** Epoch milliseconds: only mail received before this. Lets a caller page back through a busy window. */
  before?: number;
  /** Most refs to return; without it the adapter's own page size or paging applies. */
  limit?: number;
}

export interface MailLink {
  url: string;
  text?: string;
}

export interface MailMessage {
  ref: string;
  sender: string;
  subject: string;
  receivedAt: string;
  body: string;
  complete?: boolean;
  subjectIsExact?: boolean;
  /** Address the provider independently verified for this message (DKIM/DMARC aligned). */
  authenticatedSender?: string;
  /** URLs extracted from this message's HTML link attributes. */
  links?: readonly MailLink[];
}

/** Refs, newest first. `more`: the provider stopped before the end of what matched (a limit or a page cap). */
export type SearchRefs = readonly string[] & {
  readonly more?: boolean;
  /** Epoch ms of the oldest message the provider looked at, matching or not: how far back a cut-short search got. */
  readonly oldest?: number;
};

/** Refs marked as cut short when `more` holds. */
export const searchRefs = (refs: readonly string[], more: boolean, oldest?: number): SearchRefs =>
  more ? Object.assign([...refs], { more: true, ...(oldest === undefined || !Number.isFinite(oldest) ? {} : { oldest }) }) : refs;

export interface MailProvider {
  readonly id: MailProviderId;
  /** A client with its own read state, for one polling run. */
  createReadScope?(): MailProvider;
  search(query: MailQuery, timeoutMs?: number, signal?: AbortSignal): Promise<SearchRefs>;
  read(ref: string, timeoutMs?: number, signal?: AbortSignal): Promise<readonly MailMessage[]>;
  partialMessagesFor?(ref: string): readonly MailMessage[];
  clearReadState?(): void;
}

/** A read that returned only part of a thread; `partialMessagesFor(ref)` holds what arrived. */
export class MailReadError extends Error {
  readonly ref: string;

  constructor(message: string, ref: string) {
    super(message);
    this.name = "MailReadError";
    this.ref = ref;
  }
}

const DOMAIN = String.raw`(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}`;
/** Same shape the reader and both adapters accept as a sender. */
export const SAFE_SENDER = new RegExp(String.raw`^[A-Za-z0-9](?:[A-Za-z0-9._+-]{0,62}[A-Za-z0-9])?@${DOMAIN}$`);
/** A bare domain, as a sender domain. */
export const SAFE_DOMAIN = new RegExp(`^${DOMAIN}$`);
/** Subject terms are plain words: nothing that could escape either provider's query syntax. */
export const SAFE_SUBJECT_TERM = /^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,63}$/u;
/** Everything after the last `@` (the whole text when there is none). */
export const addressDomain = (address: string): string => address.slice(address.lastIndexOf("@") + 1);
/** The address is at the domain or one of its subdomains. */
export const senderInDomain = (sender: string, domain: string): boolean => {
  const host = addressDomain(sender).toLowerCase();
  const wanted = domain.toLowerCase();
  return sender.includes("@") && (host === wanted || host.endsWith(`.${wanted}`));
};

export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 100;

/** Validates a query; throws (fail closed) on anything an adapter could not translate safely. */
export function checkedQuery(
  query: MailQuery,
): Required<Pick<MailQuery, "senders" | "subjectTerms" | "senderDomains">> & Pick<MailQuery, "since" | "before" | "limit"> {
  const { limit } = query;
  const senderDomains = query.senderDomains ?? [];
  if (
    query.senders.length + senderDomains.length === 0 ||
    !query.senders.every((sender) => SAFE_SENDER.test(sender)) ||
    !senderDomains.every((domain) => SAFE_DOMAIN.test(domain)) ||
    !(query.subjectTerms ?? []).every((term) => SAFE_SUBJECT_TERM.test(term)) ||
    (query.since !== undefined && !Number.isFinite(query.since)) ||
    (query.before !== undefined && !Number.isFinite(query.before)) ||
    (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT))
  ) throw new Error("Unsupported mail query");
  return {
    senders: query.senders,
    senderDomains,
    subjectTerms: query.subjectTerms ?? [],
    ...(limit === undefined ? {} : { limit }),
    ...(query.since === undefined ? {} : { since: query.since }),
    ...(query.before === undefined ? {} : { before: query.before }),
  };
}
