import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { BrowserContext, Locator } from 'playwright';
import { describe, expect, it, vi } from 'vitest';

type Element = Awaited<ReturnType<Locator['elementHandle']>>;
import {
  confineToMockOrigin, createMockAtsGrant, isLoopbackMockOrigin, MOCK_CODE_SUBJECT, mockAtsAllows, mockVerificationPolicy,
  onMockOrigin, verificationPolicy, type MockAtsGrant,
} from '../../src/browser/mock-ats.ts';
import { isVerificationCodePattern } from '../../src/email/reader.ts';

const port = 41_234;

describe('the loopback mock origin (R32)', () => {
  it.each([
    `http://127.0.0.1:${port}/`,
    `http://127.0.0.1:${port}/job/1/greenhouse/hosted.html?step=1#top`,
    // WHATWG parsing turns these into 127.0.0.1 itself.
    `http://2130706433:${port}/`,
    `http://0x7f.1:${port}/`,
  ])('accepts %s', (url) => {
    expect(isLoopbackMockOrigin(url, port)).toBe(true);
    expect(isLoopbackMockOrigin(new URL(url), port)).toBe(true);
  });

  it.each([
    // Names are refused without a lookup, whatever they resolve to.
    `http://localhost:${port}/`,
    `http://app.localhost:${port}/`,
    `http://127.0.0.1.nip.io:${port}/`,
    `http://localtest.me:${port}/`,
    // IPv6 loopback on the same port is another service. Other loopback addresses, mapped forms, other ports, schemes and credentials.
    `http://[::1]:${port}/x`,
    `http://127.0.0.2:${port}/`,
    `http://[::ffff:127.0.0.1]:${port}/`,
    `http://[0:0:0:0:0:0:0:1]:${port + 1}/`,
    'http://127.0.0.1/',
    `http://127.0.0.1:${port + 1}/`,
    `https://127.0.0.1:${port}/`,
    `ws://127.0.0.1:${port}/`,
    `http://user:pw@127.0.0.1:${port}/`,
    `http://user@127.0.0.1:${port}/`,
    'https://boards.greenhouse.io/acme/jobs/1',
    `http://10.0.0.1:${port}/`,
    'about:blank',
    'data:text/html,x',
    'not a url',
  ])('refuses %s', (url) => {
    expect(isLoopbackMockOrigin(url, port)).toBe(false);
  });

  it('refuses the IPv6 loopback in any spelling, which the mock does not listen on', () => {
    expect(isLoopbackMockOrigin(`http://[0:0:0:0:0:0:0:1]:${port}/`, port)).toBe(false);
  });
});

describe('the mock grant', () => {
  it('allows only its own port, and only when it is genuine', () => {
    const grant = createMockAtsGrant(port, 'me@mail.example');
    expect(Object.isFrozen(grant)).toBe(true);
    expect(mockAtsAllows(grant, `http://127.0.0.1:${port}/x`)).toBe(true);
    expect(mockAtsAllows(grant, `http://127.0.0.1:${port + 1}/x`)).toBe(false);
    expect(mockAtsAllows(undefined, `http://127.0.0.1:${port}/x`)).toBe(false);
    // A look-alike object is not a grant.
    const forged = Object.freeze({ port, mailbox: 'me@mail.example' }) as MockAtsGrant;
    expect(mockAtsAllows(forged, `http://127.0.0.1:${port}/x`)).toBe(false);
  });

  it.each([[0], [65_536], [1.5], [Number.NaN]])('refuses port %s', (bad) => {
    expect(() => createMockAtsGrant(bad, 'me@mail.example')).toThrow('not a port');
  });

  it('refuses a mailbox that is not an address', () => {
    expect(() => createMockAtsGrant(port, 'me')).toThrow('not an email address');
  });

  it('answers false for a forged or absent grant without touching the page', async () => {
    const element = { evaluate: vi.fn() } as unknown as Element;
    expect(await onMockOrigin(undefined, element)).toBe(false);
    expect(await onMockOrigin({ port } as MockAtsGrant, element)).toBe(false);
    expect(element.evaluate).not.toHaveBeenCalled();
  });

  it('answers false when the element cannot be read', async () => {
    const grant = createMockAtsGrant(port, 'me@mail.example');
    const element = { evaluate: vi.fn().mockRejectedValue(new Error('disposed')) } as unknown as Element;
    expect(await onMockOrigin(grant, element)).toBe(false);
  });

  it('answers false for an element without a frame', async () => {
    const grant = createMockAtsGrant(port, 'me@mail.example');
    const element = {
      // The page function itself, run on a stand-in node.
      evaluate: vi.fn(async (read: (node: unknown) => string) => read({ ownerDocument: { location: { href: `http://127.0.0.1:${port}/x` } } })),
      ownerFrame: vi.fn().mockResolvedValue(null),
    } as unknown as Element;
    expect(await onMockOrigin(grant, element)).toBe(false);
  });

  it('confines a context to the grant\'s origin, and refuses a forged grant', async () => {
    const grant = createMockAtsGrant(port, 'me@mail.example');
    const route = vi.fn();
    const routeWebSocket = vi.fn();
    const context = { route, routeWebSocket } as unknown as BrowserContext;
    await confineToMockOrigin(context, grant);
    const [anySocket, refuse] = routeWebSocket.mock.calls[0] as [(url: URL) => boolean, (socket: { close(): void }) => void];
    expect(anySocket(new URL(`ws://127.0.0.1:${port}/a`))).toBe(true);
    const close = vi.fn();
    refuse({ close });
    expect(close).toHaveBeenCalledOnce();
    const [match, handler] = route.mock.calls[0] as [(url: URL) => boolean, (route: { abort(code: string): void }) => void];
    expect(match(new URL(`http://127.0.0.1:${port}/a`))).toBe(false);
    expect(match(new URL('https://203.0.113.9/'))).toBe(true);
    expect(match(new URL(`http://localhost:${port}/a`))).toBe(true);
    const abort = vi.fn();
    handler({ abort });
    expect(abort).toHaveBeenCalledWith('blockedbyclient');
    await expect(confineToMockOrigin(context, { port } as MockAtsGrant)).rejects.toThrow('Not a mock ATS grant');
  });

  it('builds the mock-only mail policy from the grant: own address, exact subject, anchored wording', () => {
    const policy = mockVerificationPolicy(createMockAtsGrant(port, 'me@mail.example'));
    expect(policy).toMatchObject({ senders: ['me@mail.example'], subject: MOCK_CODE_SUBJECT, subjectTerms: ['job-applier mock'], selfSent: true });
    expect(isVerificationCodePattern(policy.codePattern)).toBe(true);
    expect(policy.codePattern.exec('Your job-applier mock verification code is: AB12CD')?.[1]).toBe('AB12CD');
    expect(policy.codePattern.test('Your verification code is: AB12CD')).toBe(false);
  });

  it('picks the mock policy on the mock and the driver\'s own everywhere else', () => {
    const driver = { verificationSenders: ['no-reply@ats.example'], verificationEmail: { codePattern: /^(\d{6})$/ } };
    const grant = createMockAtsGrant(port, 'me@mail.example');
    expect(verificationPolicy(driver, grant)).toEqual(mockVerificationPolicy(grant));
    expect(verificationPolicy(driver)).toEqual({ senders: ['no-reply@ats.example'], codePattern: /^(\d{6})$/ });
    expect(verificationPolicy({ verificationSenders: [] })).toBeUndefined();
  });

  it('is granted only by tests: no shipped module outside its own makes a grant', async () => {
    const sources = (await readdir('src', { recursive: true })).filter((file) => /\.[cm]?[jt]s$/.test(file));
    expect(sources.length).toBeGreaterThan(20);
    const granting: string[] = [];
    for (const file of sources) {
      if (/\bcreateMockAtsGrant\b/.test(await readFile(path.join('src', file), 'utf8'))) granting.push(file);
    }
    expect(granting).toEqual([path.join('browser', 'mock-ats.ts')]);
  });
});
