import type { BrowserContext, Locator } from 'playwright';
import type { VerificationEmailConfig } from '../email/reader.ts';
import { SAFE_SENDER } from '../email/provider.ts';

/**
 * R32: the one exception to the dry-run guard. A dummy profile may click submit, create-account and
 * send-code controls only on the local mock ATS that a test harness started on a loopback port.
 *
 * The rule is hard-coded and never configurable: the origin must be `http://127.0.0.1:<port>` or
 * `http://[::1]:<port>`, literally. Names (`localhost`, `*.localhost`, anything resolving to loopback)
 * are refused without a lookup. The port comes from a grant object that only code holding the mock
 * server creates and hands to the engine directly; nothing reads it from the CLI, config or the environment.
 */
declare const grantBrand: unique symbol;
export interface MockAtsGrant {
  readonly [grantBrand]: true;
  readonly port: number;
  /** The candidate's own mailbox, which the mock sends its verification code from and to. */
  readonly mailbox: string;
}

const grants = new WeakSet<MockAtsGrant>();
const loopbackHosts = new Set(['127.0.0.1', '[::1]']);

/** A grant for the mock ATS the caller started on `port`. Only a test harness calls this. */
export function createMockAtsGrant(port: number, mailbox: string): MockAtsGrant {
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('The mock ATS port is not a port');
  if (!SAFE_SENDER.test(mailbox)) throw new Error('The mock ATS mailbox is not an email address');
  const grant = Object.freeze({ port, mailbox }) as MockAtsGrant;
  grants.add(grant);
  return grant;
}

/** Exactly `http://127.0.0.1:<port>` or `http://[::1]:<port>`, with nothing in between. */
export function isLoopbackMockOrigin(address: string | URL, port: number): boolean {
  const url = URL.parse(String(address));
  return url !== null && url.protocol === 'http:' && loopbackHosts.has(url.hostname) &&
    url.port === String(port) && url.username === '' && url.password === '';
}

/** Whether `address` is on the origin of a genuine grant. A forged or absent grant allows nothing. */
export function mockAtsAllows(grant: MockAtsGrant | undefined, address: string | URL): boolean {
  return grant !== undefined && grants.has(grant) && isLoopbackMockOrigin(address, grant.port);
}

/**
 * Whether the element sits on the mock origin all the way up: its own document, its frame and every
 * frame above it to the page. An iframe from anywhere else, or a page that redirected off loopback, fails.
 * The boundary is the frame chain, whose addresses come from the browser; the document's own address is
 * read in the page's world and only ever narrows the answer.
 */
type Element = Awaited<ReturnType<Locator['elementHandle']>>;

export async function onMockOrigin(grant: MockAtsGrant | undefined, element: Element): Promise<boolean> {
  if (grant === undefined || !grants.has(grant)) return false;
  try {
    const [own, owner] = await Promise.all([
      element.evaluate((node) => (node as unknown as { ownerDocument: { location: { href: string } } })
        .ownerDocument.location.href),
      element.ownerFrame(),
    ]);
    let frame = owner;
    if (!frame || !mockAtsAllows(grant, own)) return false;
    // Up to the main frame, whose address is the page's.
    for (; frame; frame = frame.parentFrame()) {
      if (!mockAtsAllows(grant, frame.url())) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * The browser of a mock run sends everything but loopback to a proxy that does not exist, so nothing it
 * loads (a redirect included, which request routing does not see) can reach another machine.
 */
export const LOOPBACK_ONLY_PROXY = { server: 'http://127.0.0.1:1', bypass: '127.0.0.1,[::1]' } as const;

/**
 * Network confinement for a mock run, on top of the proxy: every request to any other origin, loopback
 * names and ports included, is aborted, so a form post, a fetch or a frame cannot leave the mock. The mock
 * opens no WebSockets, so every one is closed before it connects (request routing does not see them).
 */
export async function confineToMockOrigin(context: BrowserContext, grant: MockAtsGrant): Promise<void> {
  if (!grants.has(grant)) throw new Error('Not a mock ATS grant');
  await Promise.all([
    context.route((url) => !mockAtsAllows(grant, url), (route) => route.abort('blockedbyclient')),
    context.routeWebSocket(() => true, (socket) => socket.close()),
  ]);
}

export const MOCK_CODE_SUBJECT = '[job-applier mock] Your verification code';

/**
 * The mock-only allowlist entry (R21, R22): the candidate's own address, the mock's exact subject and
 * wording. Used only while the target is the loopback mock; every real ATS keeps its own policy.
 */
export function mockVerificationPolicy(grant: MockAtsGrant): VerificationEmailConfig {
  return {
    senders: [grant.mailbox],
    subject: MOCK_CODE_SUBJECT,
    subjectTerms: ['job-applier mock'],
    codePattern: /^Your job-applier mock verification code is: ([A-Z0-9]{6})$/,
  };
}

/**
 * The verification-email policy for a run: the mock's own entry on the loopback mock, otherwise the
 * driver's (none for an ATS that sends no code).
 */
export function verificationPolicy(
  driver: { verificationSenders: readonly string[]; verificationEmail?: { codePattern: RegExp; linkPattern?: RegExp } },
  mock?: MockAtsGrant,
): VerificationEmailConfig | undefined {
  if (mock) return mockVerificationPolicy(mock);
  return driver.verificationEmail && { senders: driver.verificationSenders, ...driver.verificationEmail };
}
