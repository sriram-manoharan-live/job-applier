import { describe, expect, it, vi } from 'vitest';
import { checkedQuery, createGmailProvider, gmailQuery, MailReadError, OrcaReadError, senderInDomain, type OrcaGmailClient } from '../../../src/email/index.ts';

const sender = 'verify@ats.example';
const now = Date.parse('2026-12-09T12:00:00.000Z');
const DAY = 86_400_000;

describe('Gmail query translation', () => {
  it('keeps the SRI-34 query for one sender and a recent trigger', () => {
    expect(gmailQuery({ senders: [sender], since: now - 60_000 }, now)).toBe('from:(verify@ats.example) newer_than:1d');
    expect(gmailQuery({ senders: [sender], since: now + 60_000 }, now)).toBe('from:(verify@ats.example) newer_than:1d');
  });

  it('widens the day window for older triggers and combines senders and subject words', () => {
    expect(gmailQuery({ senders: [sender, 'b@ats.example'], subjectTerms: ['sign-in code'], since: now - 2.5 * DAY }, now))
      .toBe('from:(verify@ats.example OR b@ats.example) subject:("sign-in code") newer_than:3d');
    expect(gmailQuery({ senders: [sender] }, now)).toBe('from:(verify@ats.example)');
  });

  it('searches sender domains with bare domains in from:', () => {
    expect(gmailQuery({ senders: [], senderDomains: ['greenhouse-mail.io', 'acme.example'], since: now - DAY }, now))
      .toBe('from:(greenhouse-mail.io OR acme.example) newer_than:1d');
    expect(gmailQuery({ senders: [sender], senderDomains: ['acme.example'] }, now)).toBe('from:(verify@ats.example OR acme.example)');
    expect(() => gmailQuery({ senders: [], senderDomains: ['acme.example) OR (x'] }, now)).toThrow('Unsupported mail query');
    expect(() => gmailQuery({ senders: [], senderDomains: [] }, now)).toThrow('Unsupported mail query');
  });

  it('knows which addresses are at a domain', () => {
    expect(senderInDomain('a@ats.example', 'ATS.example')).toBe(true);
    expect(senderInDomain('a@mail.ats.example', 'ats.example')).toBe(true);
    expect(senderInDomain('a@notats.example', 'ats.example')).toBe(false);
    expect(senderInDomain('ats.example', 'ats.example')).toBe(false);
  });

  it('rejects input that could escape Gmail syntax', () => {
    expect(() => gmailQuery({ senders: ['a) OR (b@x.example'] }, now)).toThrow('Unsupported mail query');
    expect(() => gmailQuery({ senders: [sender], subjectTerms: ['"x" OR from:y'] }, now)).toThrow('Unsupported mail query');
    expect(checkedQuery({ senders: [sender], limit: 5 })).toEqual({ senders: [sender], senderDomains: [], subjectTerms: [], limit: 5 });
  });
});

describe('Gmail provider', () => {
  const orca = (): OrcaGmailClient & { scope: OrcaGmailClient } => {
    const scope: OrcaGmailClient = { search: vi.fn(async () => ['b']), read: vi.fn(async () => []) };
    return {
      scope,
      createReadScope: vi.fn(() => scope),
      search: vi.fn(async () => ['r1', 'r2', 'r3']),
      read: vi.fn(async () => []),
      partialMessagesFor: vi.fn(() => []),
      clearReadState: vi.fn(),
    };
  };

  it('translates the query, applies the limit and delegates reads', async () => {
    const client = orca();
    const gmail = createGmailProvider(client, () => now);
    expect(gmail.id).toBe('gmail');
    const signal = new AbortController().signal;
    expect(await gmail.search({ senders: [sender], since: now }, 5_000, signal)).toEqual(['r1', 'r2', 'r3']);
    expect(client.search).toHaveBeenCalledWith('from:(verify@ats.example) newer_than:1d', 5_000, signal);
    const limited = await gmail.search({ senders: [sender], limit: 2 });
    expect([...limited]).toEqual(['r1', 'r2']);
    // Cut to the limit with more left: the refs say so.
    expect(limited.more).toBe(true);
    expect((await gmail.search({ senders: [sender], limit: 3 })).more).toBeUndefined();
    expect(await gmail.read('r1', 10, signal)).toEqual([]);
    expect(client.read).toHaveBeenCalledWith('r1', 10, signal);
    expect(gmail.partialMessagesFor?.('r1')).toEqual([]);
    gmail.clearReadState?.();
    expect(client.clearReadState).toHaveBeenCalled();
    await expect(gmail.search({ senders: [] })).rejects.toThrow('Unsupported mail query');
    expect(client.search).toHaveBeenCalledTimes(3);
  });

  it('bounds a query above with before (epoch seconds, rounded up)', () => {
    expect(gmailQuery({ senders: [sender], before: now - 1_500 }, now)).toBe(`from:(verify@ats.example) before:${Math.ceil((now - 1_500) / 1000)}`);
  });

  it('gives each read scope its own Orca scope', async () => {
    const client = orca();
    const scoped = createGmailProvider(client, () => now).createReadScope!();
    expect(await scoped.search({ senders: [sender] })).toEqual(['b']);
    expect(client.scope.search).toHaveBeenCalledWith('from:(verify@ats.example)', undefined, undefined);
  });

  it('works with a minimal Orca client', async () => {
    const minimal: OrcaGmailClient = { search: vi.fn(async () => []), read: vi.fn(async () => []) };
    const gmail = createGmailProvider(minimal);
    expect(gmail.createReadScope!().id).toBe('gmail');
    expect(gmail.partialMessagesFor?.('x')).toEqual([]);
    expect(() => gmail.clearReadState?.()).not.toThrow();
    expect(await gmail.search({ senders: [sender], since: Date.now() })).toEqual([]);
    expect(minimal.search).toHaveBeenCalledWith('from:(verify@ats.example) newer_than:1d', undefined, undefined);
  });

  it('keeps Orca partial-read errors recognizable as mail read errors', () => {
    const error = new OrcaReadError('incomplete', 'ref');
    expect(error).toBeInstanceOf(MailReadError);
    expect(error).toMatchObject({ name: 'OrcaReadError', ref: 'ref' });
    expect(new MailReadError('x', 'y')).toMatchObject({ name: 'MailReadError', ref: 'y' });
  });
});
