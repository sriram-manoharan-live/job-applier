import { checkedQuery, DEFAULT_LIMIT, searchRefs, senderInDomain, type MailMessage, type MailProvider, type MailQuery } from "../provider.ts";
import { authenticatedSender, type InternetMessageHeader } from "./headers.ts";
import { linksFromHtml } from "./links.ts";
import type { Fetch } from "./network.ts";

/** Pages of the local-filter fallback: bounds the work when a mailbox is busy. */
const MAX_FALLBACK_PAGES = 5;
export const GRAPH_BASE_URL = "https://graph.microsoft.com/v1.0";
const REF_PREFIX = "outlook:msg:";
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_BODY_CHARS = 1_000_000;

export interface OutlookMailOptions {
  /** A Mail.Read token; `forceRefresh` after Graph rejects one. */
  getAccessToken(forceRefresh?: boolean): Promise<string>;
  fetch?: Fetch;
  baseUrl?: string;
}

type Json = Record<string, unknown>;

const object = (value: unknown): Json | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : undefined;
const text = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
/** OData string literal: single quotes doubled. Inputs are already restricted by checkedQuery. */
const literal = (value: string): string => `'${value.replace(/'/g, "''")}'`;

class GraphStatusError extends Error {
  readonly status: number;

  constructor(status: number) {
    super("Outlook mail request failed");
    this.status = status;
  }
}

/** `$filter` for a query: receipt time, senders and subject words, all server-side. */
export function outlookFilter(query: MailQuery, withSenders = true): string {
  const { senders, subjectTerms, since, before } = checkedQuery(query);
  const clauses: string[] = [];
  if (since !== undefined) clauses.push(`receivedDateTime ge ${new Date(since).toISOString()}`);
  if (before !== undefined) clauses.push(`receivedDateTime lt ${new Date(before).toISOString()}`);
  if (withSenders && senders.length > 0) {
    const from = senders.map((sender) => `from/emailAddress/address eq ${literal(sender.toLowerCase())}`);
    clauses.push(from.length === 1 ? (from[0] as string) : `(${from.join(" or ")})`);
  }
  for (const term of subjectTerms) clauses.push(`contains(subject,${literal(term)})`);
  return clauses.join(" and ");
}

/** Query string for `GET /me/messages`: newest first, ids and senders only. */
export function outlookSearchParams(query: MailQuery, withSenders = true): URLSearchParams {
  const { since, before, limit } = checkedQuery(query);
  const params = new URLSearchParams();
  const filter = outlookFilter(query, withSenders);
  if (filter) params.set("$filter", filter);
  // Graph requires $orderby properties to lead the $filter, so order only when time filters.
  if (since !== undefined || before !== undefined) params.set("$orderby", "receivedDateTime desc");
  params.set("$top", String(limit ?? DEFAULT_LIMIT));
  params.set("$select", "id,from,receivedDateTime");
  return params;
}

const senderOf = (item: Json | undefined): string | undefined =>
  text(object(object(item?.from)?.emailAddress)?.address)?.trim();

/** Graph message JSON → MailMessage; incomplete records are dropped. */
export function mailMessageFrom(raw: unknown): MailMessage | undefined {
  const item = object(raw);
  const id = text(item?.id);
  const sender = senderOf(item);
  const received = Date.parse(text(item?.receivedDateTime) ?? "");
  const body = object(item?.body);
  const content = text(body?.content);
  if (!id || !sender || !Number.isFinite(received) || content === undefined) return undefined;
  const plain = text(body?.contentType)?.toLowerCase() === "text" && content.length <= MAX_BODY_CHARS;
  const headers = Array.isArray(item?.internetMessageHeaders)
    ? (item.internetMessageHeaders as InternetMessageHeader[])
    : undefined;
  const verified = authenticatedSender(headers, sender);
  return {
    ref: `${REF_PREFIX}${id}`,
    sender,
    subject: (text(item?.subject) ?? "").trim(),
    receivedAt: new Date(received).toISOString(),
    // HTML or oversized bodies are never matched: only the plain-text rendering is trusted.
    body: plain ? content : "",
    ...(plain ? {} : { complete: false }),
    subjectIsExact: true,
    ...(verified ? { authenticatedSender: verified } : {}),
  };
}

/** The Outlook provider: Microsoft Graph `/me/messages` with a delegated Mail.Read token. */
export function createOutlookMailClient(options: OutlookMailOptions): MailProvider {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const base = options.baseUrl ?? GRAPH_BASE_URL;

  const get = async (path: string, timeoutMs: number | undefined, signal: AbortSignal | undefined, headers: Record<string, string> = {}): Promise<Json> => {
    const signals = [AbortSignal.timeout(Math.ceil(Math.max(1, timeoutMs ?? DEFAULT_TIMEOUT_MS))), ...(signal ? [signal] : [])];
    // Token errors keep their own fixed messages; network errors are replaced (they can echo the URL).
    const attempt = async (forceRefresh: boolean) => {
      const token = await options.getAccessToken(forceRefresh);
      return fetchImpl(`${base}${path}`, {
        headers: { ...headers, Authorization: `Bearer ${token}`, Accept: "application/json" },
        signal: AbortSignal.any(signals),
      }).catch(() => {
        throw new Error("Outlook mail request failed");
      });
    };
    let response = await attempt(false);
    // An expired or revoked token: refresh once and retry.
    if (response.status === 401) response = await attempt(true);
    if (!response.ok) throw new GraphStatusError(response.status);
    try {
      const parsed = object(await response.json());
      if (parsed) return parsed;
    } catch {
      // fall through
    }
    throw new Error("Outlook mail request failed");
  };

  const rowsOf = (result: Json): unknown[] => (Array.isArray(result.value) ? result.value : []);
  const ids = (result: Json, accept?: (sender: string) => boolean): string[] => {
    return rowsOf(result).flatMap((row) => {
      const item = object(row);
      const id = text(item?.id);
      if (!id) return [];
      if (accept && !accept(senderOf(item)?.toLowerCase() ?? "")) return [];
      return [`${REF_PREFIX}${id}`];
    });
  };

  /**
   * Senders filtered here rather than by Graph, following Graph's own paging links (same host only) so
   * unrelated newer mail cannot bury what is wanted. Bounded to a few pages: when the cap ends the walk with
   * pages left, the refs say so (`more`), so a caller does not take the window as fully searched.
   */
  const filteredLocally = async (query: MailQuery, timeoutMs: number | undefined, signal: AbortSignal | undefined) => {
    const { senders, senderDomains } = checkedQuery(query);
    const exact = new Set(senders.map((sender) => sender.toLowerCase()));
    const domains = senderDomains.map((domain) => domain.toLowerCase());
    const accept = (sender: string) => exact.has(sender) || domains.some((domain) => senderInDomain(sender, domain));
    const wanted = query.limit ?? DEFAULT_LIMIT;
    const found: string[] = [];
    let oldest = Number.POSITIVE_INFINITY;
    let next: string | undefined = `/me/messages?${outlookSearchParams(query, false)}`;
    for (let page = 0; next && page < MAX_FALLBACK_PAGES && found.length < wanted; page += 1) {
      const result = await get(next, timeoutMs, signal);
      found.push(...ids(result, accept));
      for (const row of rowsOf(result)) {
        const at = Date.parse(text(object(row)?.receivedDateTime) ?? '');
        if (Number.isFinite(at)) oldest = Math.min(oldest, at);
      }
      const link = text(result["@odata.nextLink"]);
      next = link?.startsWith(`${base}/`) ? link.slice(base.length) : undefined;
    }
    return searchRefs(found.slice(0, wanted), found.length > wanted || next !== undefined,
      // Past the limit, the refs kept stop short of what was scanned: they say how far back the search got.
      found.length > wanted ? undefined : oldest);
  };

  const provider: MailProvider = {
    id: "outlook",
    createReadScope: () => provider,
    async search(query, timeoutMs, signal) {
      // Graph has no reliable domain filter on the sender: domain queries are filtered here.
      if (checkedQuery(query).senderDomains.length > 0) return filteredLocally(query, timeoutMs, signal);
      try {
        return ids(await get(`/me/messages?${outlookSearchParams(query)}`, timeoutMs, signal));
      } catch (error) {
        // Graph rejects some sender filters as too complex: filter senders locally instead.
        if (!(error instanceof GraphStatusError) || error.status !== 400) throw error;
        return filteredLocally(query, timeoutMs, signal);
      }
    },
    async read(ref, timeoutMs, signal) {
      if (!ref.startsWith(REF_PREFIX) || ref.length === REF_PREFIX.length) return [];
      const id = encodeURIComponent(ref.slice(REF_PREFIX.length));
      const select = "id,subject,from,receivedDateTime,body,internetMessageHeaders";
      const result = await get(`/me/messages/${id}?$select=${select}`, timeoutMs, signal, {
        Prefer: 'outlook.body-content-type="text"',
      });
      const message = mailMessageFrom(result);
      if (!message || message.ref !== ref) return [];
      // Links come from the HTML body, in memory only: the markup is parsed here and never kept or logged.
      const html = object((await get(`/me/messages/${id}?$select=body`, timeoutMs, signal)).body);
      const htmlContent = text(html?.content);
      const isHtml = text(html?.contentType)?.toLowerCase() === "html" && htmlContent !== undefined && htmlContent.length <= MAX_BODY_CHARS;
      const links = isHtml ? linksFromHtml(htmlContent) : [];
      return [links.length > 0 ? { ...message, links } : message];
    },
  };
  return provider;
}
