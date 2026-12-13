/** Provider-neutral mail access (R40). Adapters: Gmail through Orca, Outlook through Microsoft Graph. */

export type MailProviderId = "gmail" | "outlook";

/** What to look for. Each adapter translates it into its own query language. */
export interface MailQuery {
  /** Exact sender addresses; at least one. */
  senders: readonly string[];
  /** Words the subject must contain. */
  subjectTerms?: readonly string[];
  /** Epoch milliseconds: only mail received after this. A coarse server-side window. */
  since?: number;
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

export interface MailProvider {
  readonly id: MailProviderId;
  /** A client with its own read state, for one polling run. */
  createReadScope?(): MailProvider;
  search(query: MailQuery, timeoutMs?: number, signal?: AbortSignal): Promise<readonly string[]>;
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

/** Same shape the reader and both adapters accept as a sender. */
export const SAFE_SENDER = /^[A-Za-z0-9](?:[A-Za-z0-9._+-]{0,62}[A-Za-z0-9])?@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/;
/** Subject terms are plain words: nothing that could escape either provider's query syntax. */
export const SAFE_SUBJECT_TERM = /^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,63}$/u;
export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 100;

/** Validates a query; throws (fail closed) on anything an adapter could not translate safely. */
export function checkedQuery(query: MailQuery): Required<Pick<MailQuery, "senders" | "subjectTerms">> & Pick<MailQuery, "since" | "limit"> {
  const { limit } = query;
  if (
    query.senders.length === 0 ||
    !query.senders.every((sender) => SAFE_SENDER.test(sender)) ||
    !(query.subjectTerms ?? []).every((term) => SAFE_SUBJECT_TERM.test(term)) ||
    (query.since !== undefined && !Number.isFinite(query.since)) ||
    (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT))
  ) throw new Error("Unsupported mail query");
  return {
    senders: query.senders,
    subjectTerms: query.subjectTerms ?? [],
    ...(limit === undefined ? {} : { limit }),
    ...(query.since === undefined ? {} : { since: query.since }),
  };
}
