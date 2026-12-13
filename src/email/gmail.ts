import { createOrcaGmailClient, type OrcaGmailClient } from "./orca.ts";
import { checkedQuery, searchRefs, type MailProvider, type MailQuery } from "./provider.ts";

const DAY_MS = 86_400_000;

/**
 * Gmail search syntax for a query. `since` becomes a whole-day `newer_than` window (at least
 * one day), the coarse filter Gmail offers; callers re-check receipt time locally. For one sender
 * and a recent `since` this is exactly the SRI-34 query `from:(<sender>) newer_than:1d`.
 */
export function gmailQuery(query: MailQuery, wallNow: number): string {
  const { senders, senderDomains, subjectTerms, since, before } = checkedQuery(query);
  // Gmail's `from:` with a bare domain matches that domain's mail; callers re-check senders locally.
  const parts = [`from:(${[...senders, ...senderDomains].join(" OR ")})`];
  for (const term of subjectTerms) parts.push(`subject:("${term}")`);
  if (since !== undefined) parts.push(`newer_than:${Math.max(1, Math.ceil((wallNow - since) / DAY_MS))}d`);
  // Gmail takes epoch seconds here; rounding up keeps the boundary second, which callers deduplicate.
  if (before !== undefined) parts.push(`before:${Math.ceil(before / 1000)}`);
  return parts.join(" ");
}

/** The Gmail provider: Orca's Google connector (`orca gmail search/read`), behaviour as in SRI-34. */
export function createGmailProvider(
  orca: OrcaGmailClient = createOrcaGmailClient(),
  wallNow: () => number = Date.now,
): MailProvider {
  return {
    id: "gmail",
    createReadScope: () => createGmailProvider(orca.createReadScope?.() ?? orca, wallNow),
    async search(query, timeoutMs, signal) {
      const { limit } = checkedQuery(query);
      const refs = await orca.search(gmailQuery(query, wallNow()), timeoutMs, signal);
      return limit === undefined || refs.length <= limit ? refs : searchRefs(refs.slice(0, limit), true);
    },
    read: (ref, timeoutMs, signal) => orca.read(ref, timeoutMs, signal),
    partialMessagesFor: (ref) => orca.partialMessagesFor?.(ref) ?? [],
    clearReadState: () => orca.clearReadState?.(),
  };
}
