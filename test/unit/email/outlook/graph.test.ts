import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  authenticatedSender,
  createOutlookAuth,
  createOutlookMailClient,
  mailMessageFrom,
  outlookFilter,
  outlookSearchParams,
} from '../../../../src/email/outlook/index.ts';
import { createKeychainSecret } from '../../../../src/secrets/index.ts';
import { FAKE_CLIENT_ID, startFakeMicrosoft, type FakeGraphMessage, type FakeMicrosoft } from '../../../support/fake-microsoft.ts';

const sender = 'verify@ats.example';
const since = Date.parse('2026-12-09T11:59:00.000Z');
const synthetic = (overrides: Partial<FakeGraphMessage> = {}): FakeGraphMessage => ({
  id: 'AAMk-synthetic/1+=',
  from: sender,
  subject: 'Your sign-in code',
  receivedDateTime: '2026-12-09T12:00:00Z',
  body: 'Your verification code is: 482691',
  ...overrides,
});

describe('Outlook query translation', () => {
  it('builds a $filter from receipt time, senders and subject words', () => {
    expect(outlookFilter({ senders: [sender], since })).toBe(
      "receivedDateTime ge 2026-12-09T11:59:00.000Z and from/emailAddress/address eq 'verify@ats.example'",
    );
    expect(outlookFilter({ senders: ['A@ats.example', 'b@ats.example'], subjectTerms: ["sign-in code", 'Verify'] })).toBe(
      "(from/emailAddress/address eq 'a@ats.example' or from/emailAddress/address eq 'b@ats.example')" +
      " and contains(subject,'sign-in code') and contains(subject,'Verify')",
    );
    expect(outlookFilter({ senders: [sender] }, false)).toBe('');
    expect(outlookFilter({ senders: [sender], since, before: since + 60_000 })).toBe(
      "receivedDateTime ge 2026-12-09T11:59:00.000Z and receivedDateTime lt 2026-12-09T12:00:00.000Z and from/emailAddress/address eq 'verify@ats.example'",
    );
    expect(outlookSearchParams({ senders: [sender], before: since }).get('$orderby')).toBe('receivedDateTime desc');
    // Domains are never sent to Graph: they are checked locally.
    expect(outlookFilter({ senders: [], senderDomains: ['ats.example'], since })).toBe('receivedDateTime ge 2026-12-09T11:59:00.000Z');
  });

  it('orders newest first only when it filters by time, and caps $top', () => {
    expect(Object.fromEntries(outlookSearchParams({ senders: [sender], since, limit: 5 }))).toEqual({
      $filter: "receivedDateTime ge 2026-12-09T11:59:00.000Z and from/emailAddress/address eq 'verify@ats.example'",
      $orderby: 'receivedDateTime desc',
      $top: '5',
      $select: 'id,from,receivedDateTime',
    });
    expect(Object.fromEntries(outlookSearchParams({ senders: [sender] }, false))).toEqual({ $top: '50', $select: 'id,from,receivedDateTime' });
  });

  it('rejects queries it could not translate safely', () => {
    expect(() => outlookFilter({ senders: [] })).toThrow('Unsupported mail query');
    expect(() => outlookFilter({ senders: ["x'@ats.example"] })).toThrow('Unsupported mail query');
    expect(() => outlookFilter({ senders: [sender], subjectTerms: ["code') or true"] })).toThrow('Unsupported mail query');
    expect(() => outlookFilter({ senders: [sender], since: Number.NaN })).toThrow('Unsupported mail query');
    expect(() => outlookFilter({ senders: [sender], limit: 0 })).toThrow('Unsupported mail query');
    expect(() => outlookFilter({ senders: [sender], limit: 101 })).toThrow('Unsupported mail query');
    expect(() => outlookFilter({ senders: [sender], limit: 1.5 })).toThrow('Unsupported mail query');
  });
});

describe('Outlook sender authentication', () => {
  const external = { name: 'X-MS-Exchange-Organization-AuthAs', value: 'Anonymous' };
  const header = (value: unknown, name: unknown = 'Authentication-Results') =>
    [{ name: 'Received', value: 'x' }, { name, value }, external];
  const pass = 'spf=pass; dmarc=pass action=none header.from=ats.example; compauth=pass reason=100';

  it('accepts Exchange Online DMARC and compauth pass aligned with the sender domain', () => {
    expect(authenticatedSender(header('spf=pass smtp.mailfrom=ats.example; dkim=pass header.d=ats.example;dmarc=pass action=none header.from=ATS.example;compauth=pass'), sender)).toBe(sender);
    expect(authenticatedSender(header('mx.protection.outlook.com; dmarc=pass header.from=ats.example; compauth=pass', 'authentication-results'), sender)).toBe(sender);
    expect(authenticatedSender(header('spf=pass (comment; with a semicolon) smtp.mailfrom=ats.example; dmarc=pass (p=none) header.from=ats.example; compauth=pass (r=1)'), sender)).toBe(sender);
    expect(authenticatedSender([{ name: 'Authentication-Results', value: pass }, { name: 'x-ms-exchange-organization-authas', value: ' anonymous ' }], sender)).toBe(sender);
  });

  it('rejects failing, misaligned, foreign or missing results', () => {
    expect(authenticatedSender(header('spf=pass; dmarc=fail action=none header.from=ats.example; compauth=pass'), sender)).toBeUndefined();
    expect(authenticatedSender(header('spf=pass; dmarc=bestguesspass header.from=ats.example; compauth=pass'), sender)).toBeUndefined();
    expect(authenticatedSender(header('spf=pass; dmarc=pass header.from=evil.example; compauth=pass'), sender)).toBeUndefined();
    expect(authenticatedSender(header('spf=pass; dkim=pass header.d=ats.example; compauth=pass'), sender)).toBeUndefined();
    expect(authenticatedSender(header('spf=pass; dmarc=pass; compauth=pass'), sender)).toBeUndefined();
    expect(authenticatedSender(header('spf=pass; dmarc=pass header.from=ats.example'), sender)).toBeUndefined();
    expect(authenticatedSender(header('spf=pass; dmarc=pass header.from=ats.example; compauth=fail reason=000'), sender)).toBeUndefined();
    expect(authenticatedSender(header('mx.evil.example; dmarc=pass header.from=ats.example; compauth=pass'), sender)).toBeUndefined();
    expect(authenticatedSender(header(42), sender)).toBeUndefined();
    expect(authenticatedSender([{ name: 7, value: pass }, external], sender)).toBeUndefined();
    expect(authenticatedSender([external], sender)).toBeUndefined();
    expect(authenticatedSender([], sender)).toBeUndefined();
    expect(authenticatedSender(undefined, sender)).toBeUndefined();
  });

  it('trusts the stamp only on mail Exchange received from outside', () => {
    // Internal, connector or relayed mail: Exchange may not stamp it, so a sender-written header can sit on top.
    expect(authenticatedSender([{ name: 'Authentication-Results', value: pass }], sender)).toBeUndefined();
    expect(authenticatedSender([{ name: 'Authentication-Results', value: pass }, { name: 'X-MS-Exchange-Organization-AuthAs', value: 'Internal' }], sender)).toBeUndefined();
    expect(authenticatedSender([{ name: 'Authentication-Results', value: pass }, { name: 'X-MS-Exchange-Organization-AuthAs', value: 7 }], sender)).toBeUndefined();
  });

  it('reads only the topmost header, so a forged lower one cannot vouch', () => {
    const headers = [
      { name: 'Authentication-Results', value: 'spf=fail; dmarc=fail header.from=ats.example; compauth=fail' },
      { name: 'Authentication-Results', value: pass },
      external,
    ];
    expect(authenticatedSender(headers, sender)).toBeUndefined();
  });
});

describe('Graph message mapping', () => {
  it('maps a plain-text message and drops incomplete records', () => {
    const raw = {
      id: 'm1', subject: ' Code ', receivedDateTime: '2026-12-09T12:00:00Z',
      from: { emailAddress: { address: sender } }, body: { contentType: 'text', content: 'Your verification code is: 482691' },
    };
    expect(mailMessageFrom(raw)).toEqual({
      ref: 'outlook:msg:m1', sender, subject: 'Code', receivedAt: '2026-12-09T12:00:00.000Z',
      body: 'Your verification code is: 482691', subjectIsExact: true,
    });
    expect(mailMessageFrom({ ...raw, subject: undefined })?.subject).toBe('');
    expect(mailMessageFrom({ ...raw, body: { contentType: 'html', content: '<p>Your code</p>' } })).toMatchObject({ body: '', complete: false });
    expect(mailMessageFrom({ ...raw, body: { contentType: 'text', content: 'x'.repeat(1_000_001) } })).toMatchObject({ body: '', complete: false });
    expect(mailMessageFrom({ ...raw, body: { contentType: 'text' } })).toBeUndefined();
    expect(mailMessageFrom({ ...raw, id: 5 })).toBeUndefined();
    expect(mailMessageFrom({ ...raw, from: {} })).toBeUndefined();
    expect(mailMessageFrom({ ...raw, receivedDateTime: 'yesterday' })).toBeUndefined();
    expect(mailMessageFrom(null)).toBeUndefined();
    expect(mailMessageFrom([])).toBeUndefined();
  });
});

describe('Outlook mail client against a fake Graph server', () => {
  let ms: FakeMicrosoft;
  let getAccessToken: (forceRefresh?: boolean) => Promise<string>;

  beforeEach(async () => {
    ms = await startFakeMicrosoft();
    const saved = new Map<string, string>();
    const secret = createKeychainSecret('job-applier:mail:outlook', {
      createEntry: (service) => ({ getPassword: () => saved.get(service) ?? null, setPassword: (value) => { saved.set(service, value); }, deletePassword: () => saved.delete(service) }),
    });
    const auth = createOutlookAuth({ clientId: FAKE_CLIENT_ID, secret, fetch: ms.fetch });
    await auth.connect(() => undefined);
    getAccessToken = vi.fn((force?: boolean) => auth.getAccessToken(force));
  });
  afterEach(async () => { await ms.stop(); });

  const client = () => createOutlookMailClient({ getAccessToken, fetch: ms.fetch });

  it('searches newest first by sender and time, then reads plain text with headers', async () => {
    ms.messages = [
      synthetic(),
      synthetic({ id: 'newer', receivedDateTime: '2026-12-09T12:05:00Z' }),
      synthetic({ id: 'old', receivedDateTime: '2026-12-08T12:00:00Z' }),
      synthetic({ id: 'other', from: 'news@other.example' }),
    ];
    const outlook = client();
    expect(outlook.id).toBe('outlook');
    expect(outlook.createReadScope?.()).toBe(outlook);
    const refs = await outlook.search({ senders: [sender], since });
    expect(refs).toEqual(['outlook:msg:newer', 'outlook:msg:AAMk-synthetic/1+=']);
    const [request] = ms.graphRequests();
    expect(request!.path).toBe('/graph/v1.0/me/messages');
    expect(request!.headers.authorization).toBe('Bearer fake-access-token-1');
    expect(request!.query.get('$select')).toBe('id,from,receivedDateTime');

    expect(await outlook.read(refs[1]!)).toEqual([{
      ref: 'outlook:msg:AAMk-synthetic/1+=', sender, subject: 'Your sign-in code', receivedAt: '2026-12-09T12:00:00.000Z',
      body: 'Your verification code is: 482691', subjectIsExact: true, authenticatedSender: sender,
    }]);
    const read = ms.graphRequests()[1]!;
    expect(read.path).toBe('/graph/v1.0/me/messages/AAMk-synthetic%2F1%2B%3D');
    expect(read.headers.prefer).toBe('outlook.body-content-type="text"');
    expect(read.query.get('$select')).toBe('id,subject,from,receivedDateTime,body,internetMessageHeaders');
  });

  it('adds links from the HTML body with a second, body-only request, and never keeps the markup', async () => {
    const html = '<html><body><p>Hi</p><a href="https://ats.example/verify?token=Synthetic1">Continue here:</a></body></html>';
    ms.messages = [synthetic({ body: 'Continue here: (link)', html })];
    const [message] = await client().read('outlook:msg:AAMk-synthetic/1+=');
    expect(message!.links).toEqual([{ url: 'https://ats.example/verify?token=Synthetic1', text: 'Continue here:' }]);
    expect(message!.body).toBe('Continue here: (link)');
    expect(JSON.stringify(message)).not.toContain('<');
    const [textRead, htmlRead] = ms.graphRequests();
    expect(textRead!.headers.prefer).toBe('outlook.body-content-type="text"');
    expect(htmlRead!.path).toBe(textRead!.path);
    expect(htmlRead!.headers.prefer).toBeUndefined();
    expect(htmlRead!.query.get('$select')).toBe('body');
  });

  it('adds no links when the HTML has none, is not HTML, or is oversized', async () => {
    const outlook = client();
    ms.messages = [synthetic({ html: '<p>No links here</p>' })];
    expect((await outlook.read('outlook:msg:AAMk-synthetic/1+='))[0]).not.toHaveProperty('links');
    ms.messages = [synthetic({ html: `<a href="https://ats.example/x">x</a>${' '.repeat(1_000_001)}` })];
    expect((await outlook.read('outlook:msg:AAMk-synthetic/1+='))[0]).not.toHaveProperty('links');
    ms.messages = [synthetic()];
    expect((await outlook.read('outlook:msg:AAMk-synthetic/1+='))[0]).not.toHaveProperty('links');
  });

  it('treats a non-HTML or missing second body as having no links, and a failed one as a failed read', async () => {
    ms.messages = [synthetic()];
    const fetchSecondAs = (second: Response | Error) => {
      let calls = 0;
      return createOutlookMailClient({
        getAccessToken: async () => 'fake-access-token-1',
        fetch: (input, init) => (++calls === 2 ? (second instanceof Error ? Promise.reject(second) : Promise.resolve(second)) : ms.fetch(input, init)),
      });
    };
    const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
    expect((await fetchSecondAs(json({ body: { contentType: 'text', content: '<a href="https://ats.example/x">x</a>' } })).read('outlook:msg:AAMk-synthetic/1+='))[0]).not.toHaveProperty('links');
    expect((await fetchSecondAs(json({})).read('outlook:msg:AAMk-synthetic/1+='))[0]).not.toHaveProperty('links');
    await expect(fetchSecondAs(new Response('{}', { status: 500 })).read('outlook:msg:AAMk-synthetic/1+=')).rejects.toThrow(/^Outlook mail request failed$/);
    await expect(fetchSecondAs(new Error('network secret')).read('outlook:msg:AAMk-synthetic/1+=')).rejects.toThrow(/^Outlook mail request failed$/);
  });

  it('accepts the fractional time budgets the reader passes', async () => {
    ms.messages = [synthetic()];
    expect(await client().search({ senders: [sender] }, 1882.91)).toEqual(['outlook:msg:AAMk-synthetic/1+=']);
    expect(await client().read('outlook:msg:AAMk-synthetic/1+=', 1999.5)).toHaveLength(1);
  });

  it('applies the limit and subject words', async () => {
    ms.messages = [synthetic({ id: 'a' }), synthetic({ id: 'b', subject: 'Welcome' }), synthetic({ id: 'c', receivedDateTime: '2026-12-09T12:01:00Z' })];
    expect(await client().search({ senders: [sender], subjectTerms: ['code'], limit: 1 })).toEqual(['outlook:msg:c']);
  });

  it('falls back to a time-only filter and checks senders locally when Graph calls the filter too complex', async () => {
    ms.options.rejectSenderFilter = true;
    ms.messages = [synthetic(), synthetic({ id: 'other', from: 'news@other.example' })];
    expect(await client().search({ senders: ['VERIFY@ats.example'], since })).toEqual(['outlook:msg:AAMk-synthetic/1+=']);
    expect(ms.graphRequests()[1]!.query.get('$filter')).toBe('receivedDateTime ge 2026-12-09T11:59:00.000Z');
  });

  it('searches sender domains by time only and keeps mail from the domain or its subdomains', async () => {
    ms.messages = [
      synthetic({ id: 'sub', from: 'no-reply@us.ats.example' }),
      synthetic({ id: 'exact', from: 'jobs@ats.example', receivedDateTime: '2026-12-09T12:01:00Z' }),
      synthetic({ id: 'lookalike', from: 'x@notats.example' }),
      synthetic({ id: 'listed', from: 'person@other.example' }),
    ];
    expect(await client().search({ senders: ['person@other.example'], senderDomains: ['ATS.example'], since }))
      .toEqual(['outlook:msg:exact', 'outlook:msg:sub', 'outlook:msg:listed']);
    const [request] = ms.graphRequests();
    expect(request!.query.get('$filter')).toBe('receivedDateTime ge 2026-12-09T11:59:00.000Z');
  });

  it('follows Graph paging in the fallback so unrelated newer mail cannot hide a code', async () => {
    ms.options.rejectSenderFilter = true;
    ms.options.pageSize = 2;
    ms.messages = [
      synthetic({ id: 'n1', from: 'news@other.example', receivedDateTime: '2026-12-09T12:05:00Z' }),
      synthetic({ id: 'n2', from: 'news@other.example', receivedDateTime: '2026-12-09T12:04:00Z' }),
      synthetic({ id: 'n3', from: 'news@other.example', receivedDateTime: '2026-12-09T12:03:00Z' }),
      synthetic({ id: 'code', receivedDateTime: '2026-12-09T12:02:00Z' }),
    ];
    expect(await client().search({ senders: [sender], since })).toEqual(['outlook:msg:code']);
    // A limit stops the paging once enough matches are found.
    ms.messages = [synthetic({ id: 'a' }), synthetic({ id: 'b' }), synthetic({ id: 'c' })];
    const limited = await client().search({ senders: [sender], since, limit: 1 });
    expect([...limited]).toEqual(['outlook:msg:a']);
    expect(limited.more).toBe(true);
  });

  it('says the search was cut short when the page cap ends the fallback with pages left', async () => {
    ms.options.pageSize = 1;
    ms.messages = [
      ...Array.from({ length: 6 }, (_, n) => synthetic({ id: `n${n}`, from: 'news@other.example', receivedDateTime: `2026-12-09T12:0${9 - n}:00Z` })),
      synthetic({ id: 'old', from: 'jobs@ats.example', receivedDateTime: '2026-12-09T12:00:00Z' }),
    ];
    const refs = await client().search({ senders: [], senderDomains: ['ats.example'], since });
    expect([...refs]).toEqual([]);
    expect(refs.more).toBe(true);
    // Paging that reaches the end is complete.
    ms.messages = [synthetic({ id: 'only', from: 'jobs@ats.example' })];
    expect((await client().search({ senders: [], senderDomains: ['ats.example'], since })).more).toBeUndefined();
  });

  it('never follows a paging link to another host', async () => {
    ms.options.failNextGraph = 400;
    const requests = ms.graphRequests().length;
    ms.messages = [synthetic()];
    ms.options.rawNextGraph = JSON.stringify({
      value: [{ id: 'ok', from: { emailAddress: { address: sender } } }],
      '@odata.nextLink': 'https://evil.example/v1.0/me/messages',
    });
    // failNextGraph answers the first request; rawNextGraph the second.
    expect(await client().search({ senders: [sender] })).toEqual(['outlook:msg:ok']);
    expect(ms.graphRequests().length - requests).toBe(2);
  });

  it('drops fallback rows whose sender is missing', async () => {
    ms.options.failNextGraph = 400;
    ms.options.rawNextGraph = JSON.stringify({ value: [{ id: 'nofrom' }, { id: 'ok', from: { emailAddress: { address: sender } } }] });
    expect(await client().search({ senders: [sender] })).toEqual(['outlook:msg:ok']);
  });

  it('skips rows without an id and tolerates a missing value array', async () => {
    ms.options.rawNextGraph = JSON.stringify({ value: [{ from: {} }, 'x', { id: 'ok' }] });
    expect(await client().search({ senders: [sender] })).toEqual(['outlook:msg:ok']);
    ms.options.rawNextGraph = '{}';
    expect(await client().search({ senders: [sender] })).toEqual([]);
  });

  it('refreshes the token once after a 401 and retries', async () => {
    ms.messages = [synthetic()];
    ms.options.expireNextToken = true;
    expect(await client().search({ senders: [sender] })).toEqual(['outlook:msg:AAMk-synthetic/1+=']);
    expect(getAccessToken).toHaveBeenNthCalledWith(1, false);
    expect(getAccessToken).toHaveBeenNthCalledWith(2, true);
    expect(ms.grants('refresh_token')).toHaveLength(1);
  });

  it('fails with a fixed message on errors, bad JSON, timeouts and aborts', async () => {
    const outlook = client();
    ms.options.failNextGraph = 500;
    await expect(outlook.search({ senders: [sender] })).rejects.toThrow(/^Outlook mail request failed$/);
    ms.options.failNextGraph = 400;
    ms.options.rejectSenderFilter = false;
    ms.messages = [synthetic()];
    // A 400 retries without the sender filter.
    expect(await outlook.search({ senders: [sender] })).toEqual(['outlook:msg:AAMk-synthetic/1+=']);
    ms.options.rawNextGraph = 'not json';
    await expect(outlook.read('outlook:msg:x')).rejects.toThrow(/^Outlook mail request failed$/);
    ms.options.rawNextGraph = '[1]';
    await expect(outlook.read('outlook:msg:x')).rejects.toThrow(/^Outlook mail request failed$/);
    ms.revokeAccessTokens();
    ms.options.expiresIn = 3600;
    // Still 401 after the forced refresh: the refreshed token is valid, so this succeeds.
    expect(await outlook.read('outlook:msg:AAMk-synthetic/1+=')).toHaveLength(1);
    const aborted = new AbortController();
    aborted.abort();
    await expect(outlook.read('outlook:msg:x', 1_000, aborted.signal)).rejects.toThrow(/^Outlook mail request failed$/);
    await expect(createOutlookMailClient({ getAccessToken, fetch: () => Promise.reject(new Error('network secret')) })
      .search({ senders: [sender] })).rejects.toThrow(/^Outlook mail request failed$/);
    await expect(outlook.search({ senders: [] })).rejects.toThrow('Unsupported mail query');
  });

  it('passes a not-connected error through', async () => {
    const notConnected = Object.assign(new Error('Outlook is not connected. Run `apply mail connect outlook`.'), { name: 'OutlookNotConnectedError' });
    const outlook = createOutlookMailClient({ getAccessToken: () => Promise.reject(notConnected), fetch: ms.fetch });
    await expect(outlook.search({ senders: [sender] })).rejects.toBe(notConnected);
  });

  it('returns nothing for foreign refs, missing or mismatched messages', async () => {
    const outlook = client();
    expect(await outlook.read('gmail:thread:1')).toEqual([]);
    expect(await outlook.read('outlook:msg:')).toEqual([]);
    ms.options.rawNextGraph = JSON.stringify({ id: 'different', receivedDateTime: '2026-12-09T12:00:00Z', from: { emailAddress: { address: sender } }, body: { contentType: 'text', content: '' } });
    expect(await outlook.read('outlook:msg:asked')).toEqual([]);
    ms.options.rawNextGraph = JSON.stringify({ id: 'asked' });
    expect(await outlook.read('outlook:msg:asked')).toEqual([]);
    await expect(outlook.read('outlook:msg:missing')).rejects.toThrow('Outlook mail request failed');
  });

  it('uses the global fetch and the real Graph origin by default', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ value: [] })));
    try {
      expect(await createOutlookMailClient({ getAccessToken: async () => 'token' }).search({ senders: [sender] })).toEqual([]);
      expect(String(fetchSpy.mock.calls[0]![0])).toMatch(/^https:\/\/graph\.microsoft\.com\/v1\.0\/me\/messages\?/);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('says how far back a cut-short search got, even when it found nothing', async () => {
    ms.options.pageSize = 1;
    ms.messages = Array.from({ length: 7 }, (_, n) => synthetic({ id: `n${n}`, from: 'news@other.example', receivedDateTime: `2026-12-09T12:0${9 - n}:00Z` }));
    const refs = await client().search({ senders: [], senderDomains: ['ats.example'], since });
    expect([...refs]).toEqual([]);
    expect(refs.oldest).toBe(Date.parse('2026-12-09T12:05:00Z'));
    // Past the limit the refs themselves say where it stopped.
    ms.options.pageSize = 10;
    ms.messages = Array.from({ length: 4 }, (_, n) => synthetic({ id: `a${n}`, from: 'jobs@ats.example', receivedDateTime: `2026-12-09T12:0${9 - n}:00Z` }));
    expect((await client().search({ senders: [], senderDomains: ['ats.example'], since, limit: 2 })).oldest).toBeUndefined();
  });
});
