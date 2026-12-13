import { checkedQuery, searchRefs, senderInDomain, type MailMessage, type MailProvider, type MailQuery } from '../../src/email/provider.ts';

/** A mail provider over an in-memory mailbox. Messages can be delivered between passes. */
export interface FakeMailbox extends MailProvider {
  deliver(...messages: MailMessage[]): void;
  queries: MailQuery[];
  reads: string[];
  /** Refs whose read fails. */
  failing: Set<string>;
}

export function fakeMailbox(initial: MailMessage[] = [], id: 'gmail' | 'outlook' = 'gmail'): FakeMailbox {
  const messages = [...initial];
  const box: FakeMailbox = {
    id,
    queries: [],
    reads: [],
    failing: new Set(),
    deliver: (...more) => messages.push(...more),
    async search(query) {
      const { senders, senderDomains, since, before, limit } = checkedQuery(query);
      box.queries.push(query);
      // Newest first, as both real providers return them.
      const refs = [...new Set(messages
        .filter((message) => senders.includes(message.sender) || senderDomains.some((domain) => senderInDomain(message.sender, domain)))
        .filter((message) => since === undefined || Date.parse(message.receivedAt) >= since)
        .filter((message) => before === undefined || Date.parse(message.receivedAt) < before)
        .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
        .map((message) => message.ref))];
      return limit === undefined ? refs : searchRefs(refs.slice(0, limit), refs.length > limit);
    },
    async read(ref) {
      box.reads.push(ref);
      if (box.failing.has(ref)) throw new Error('read failed');
      return messages.filter((message) => message.ref === ref);
    },
  };
  return box;
}

let counter = 0;
/**
 * A message; `body` defaults to plain text. The provider verified the sender (as Gmail and Outlook report on mail
 * that passes DMARC) unless `unverified` is set.
 */
export function mail(
  sender: string, subject: string, body: string, receivedAt: string, extra: Partial<MailMessage> & { unverified?: boolean } = {},
): MailMessage {
  counter += 1;
  const { unverified, ...rest } = extra;
  return { ref: `msg-${counter}`, sender, subject, body, receivedAt, complete: true, ...(unverified ? {} : { authenticatedSender: sender }), ...rest };
}
