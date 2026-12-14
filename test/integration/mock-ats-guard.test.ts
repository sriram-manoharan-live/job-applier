/**
 * R32 / AC2: the dummy profile's exception to the dry-run guard holds only on the loopback mock ATS's
 * own origin. Everywhere else — another port, a loopback name, a redirect off loopback, any iframe that
 * is not the mock's own — submit, create-account and send-code are still refused, in real Chromium.
 */
import path from 'node:path';
import type { Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createSubmitAuthority } from '../../src/browser/authorization.ts';
import { createActionGuard, GuardStop } from '../../src/browser/guard.ts';
import {
  confineToMockOrigin, createMockAtsGrant, LOOPBACK_ONLY_PROXY, onMockOrigin, type MockAtsGrant,
} from '../../src/browser/mock-ats.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { useFixtureServer } from '../support/use-fixture-server.ts';
import { startMockAts, type MockAtsServer } from '../mock-ats/server.ts';

const fixtures = useFixtureServer();
const { newPage } = useFixtureBrowser(fixtures);
let mock: MockAtsServer;
beforeAll(async () => {
  mock = await startMockAts({ orca: path.resolve('test/fixtures/orca/fake-orca-mail'), mailbox: 'me@mail.example' });
});
afterAll(() => mock.close());

/** Submit, Create Account and Send code, each recording its own click. */
const controls = `
  <button type="button" id="submit">Submit application</button>
  <button type="button" id="create">Create Account</button>
  <button type="button" id="send">Send verification code</button>
  <script>
    window.clicks = [];
    for (const id of ['submit', 'create', 'send']) document.getElementById(id).addEventListener('click', () => window.clicks.push(id));
  </script>`;
const html = (body: string) => `<!doctype html><html><body>${body}</body></html>`;

/** Serves `body` at `url` in this page's context, as that origin would. */
async function serve(page: Page, url: string, body: string) {
  await page.context().route(url, (route) => route.fulfill({ contentType: 'text/html', body: html(body) }));
}

function guarded(grant?: MockAtsGrant) {
  const authority = createSubmitAuthority();
  const warn = vi.fn();
  const guard = createActionGuard({
    mode: 'dry-run', logger: { warn }, consumeAuthorization: authority.consume, ...(grant && { mockAts: grant }),
  });
  return { guard, authority, warn };
}

/** Tries all three dangerous controls inside `root`; returns the classes that were refused. */
async function attempt(page: Page, frameSelector: string | undefined, grant: MockAtsGrant | undefined) {
  const root = frameSelector ? page.frameLocator(frameSelector) : page;
  const { guard, authority } = guarded(grant);
  const refused: string[] = [];
  for (const [id, needsToken] of [['submit', true], ['create', false], ['send', false]] as const) {
    const target = root.locator(`#${id}`);
    try {
      await guard(target, { kind: 'click' }, needsToken ? await authority.issue(target, 'click') : undefined);
    } catch (error) {
      if (!(error instanceof GuardStop)) throw error;
      refused.push(error.actionClass);
    }
  }
  return refused;
}

const recorded = () => (globalThis as unknown as { clicks: string[] }).clicks;
const clicks = (page: Page, frame?: string) =>
  frame ? page.frameLocator(frame).locator('body').evaluate(recorded) : page.evaluate(recorded);

describe('on the mock ATS\'s own loopback origin', () => {
  it('lets the dummy profile submit (with the gate\'s token), create an account and send a code', async () => {
    const page = await newPage();
    await serve(page, mock.url('/job/1/own.html'), controls);
    await page.goto(mock.url('/job/1/own.html'));
    expect(await attempt(page, undefined, mock.grant)).toEqual([]);
    expect(await clicks(page)).toEqual(['submit', 'create', 'send']);
  });

  it('still needs the token for submit', async () => {
    const page = await newPage();
    await serve(page, mock.url('/job/1/own.html'), controls);
    await page.goto(mock.url('/job/1/own.html'));
    const { guard } = guarded(mock.grant);
    await expect(guard(page.locator('#submit'), { kind: 'click' })).rejects.toMatchObject({ actionClass: 'submit' });
    expect(await clicks(page)).toEqual([]);
  });

  it('lets a same-origin mock iframe act too', async () => {
    const page = await newPage();
    await serve(page, mock.url('/job/1/inner.html'), controls);
    await serve(page, mock.url('/job/1/outer.html'), `<iframe id="f" src="${mock.url('/job/1/inner.html')}"></iframe>`);
    await page.goto(mock.url('/job/1/outer.html'));
    await page.frameLocator('#f').locator('#send').waitFor();
    expect(await attempt(page, '#f', mock.grant)).toEqual([]);
  });
});

describe('anywhere else the dummy profile is still refused', () => {
  const all = ['submit', 'create-account', 'send-verification'];

  it('without a grant, even on the mock', async () => {
    const page = await newPage();
    await serve(page, mock.url('/job/1/own.html'), controls);
    await page.goto(mock.url('/job/1/own.html'));
    expect(await attempt(page, undefined, undefined)).toEqual(all);
    // A look-alike grant is no grant.
    expect(await attempt(page, undefined, Object.freeze({ port: mock.port, mailbox: 'me@mail.example' }) as MockAtsGrant)).toEqual(all);
    expect(await clicks(page)).toEqual([]);
  });

  it('with a grant for another port', async () => {
    const page = await newPage();
    await serve(page, mock.url('/job/1/own.html'), controls);
    await page.goto(mock.url('/job/1/own.html'));
    expect(await attempt(page, undefined, createMockAtsGrant(mock.port + 1, 'me@mail.example'))).toEqual(all);
  });

  it.each([
    ['a loopback name for the mock\'s own port', () => `http://localhost:${mock.port}/job/1/own.html`],
    ['another loopback address', () => `http://127.0.0.2:${mock.port}/job/1/own.html`],
    ['another loopback port (the fixture server)', () => fixtures().url('/own.html')],
    ['a name that resolves to loopback', () => `http://mock.localhost:${mock.port}/job/1/own.html`],
    ['a public host', () => 'https://boards.greenhouse.io/acme/jobs/1'],
  ])('on %s', async (_name, address) => {
    const page = await newPage();
    await serve(page, address(), controls);
    await page.goto(address());
    expect(await attempt(page, undefined, mock.grant)).toEqual(all);
    expect(await clicks(page)).toEqual([]);
  });

  it('after a redirect from the mock off loopback', async () => {
    const page = await newPage();
    const away = fixtures().altUrl('/away.html');
    await page.context().route(mock.url('/job/1/start.html'), (route) => route.fulfill({ status: 302, headers: { location: away } }));
    // Redirected requests skip routing: the other server answers for itself.
    fixtures().route('GET', '/away.html', (_req, res) => { res.writeHead(200, { 'content-type': 'text/html' }).end(html(controls)); });
    await page.goto(mock.url('/job/1/start.html'));
    expect(page.url()).toBe(away);
    expect(await attempt(page, undefined, mock.grant)).toEqual(all);
    expect(await clicks(page)).toEqual([]);
  });

  it.each([
    ['a cross-origin iframe', () => fixtures().altUrl('/inner.html')],
    ['an iframe on a loopback name for the mock\'s port', () => `http://localhost:${mock.port}/job/1/inner.html`],
  ])('inside %s of a mock page', async (_name, inner) => {
    const page = await newPage();
    await serve(page, inner(), controls);
    await serve(page, mock.url('/job/1/outer.html'), `<iframe id="f" src="${inner()}"></iframe>`);
    await page.goto(mock.url('/job/1/outer.html'));
    await page.frameLocator('#f').locator('#send').waitFor();
    expect(await attempt(page, '#f', mock.grant)).toEqual(all);
    expect(await clicks(page, '#f')).toEqual([]);
  });

  it('inside a srcdoc iframe of a mock page', async () => {
    const page = await newPage();
    const srcdoc = html(controls).replace(/"/g, '&quot;');
    await serve(page, mock.url('/job/1/outer.html'), `<iframe id="f" srcdoc="${srcdoc}"></iframe>`);
    await page.goto(mock.url('/job/1/outer.html'));
    await page.frameLocator('#f').locator('#send').waitFor();
    expect(await attempt(page, '#f', mock.grant)).toEqual(all);
  });

  it('inside a mock iframe embedded by a page off loopback', async () => {
    const page = await newPage();
    await serve(page, mock.url('/job/1/inner.html'), controls);
    await serve(page, fixtures().altUrl('/outer.html'), `<iframe id="f" src="${mock.url('/job/1/inner.html')}"></iframe>`);
    await page.goto(fixtures().altUrl('/outer.html'));
    await page.frameLocator('#f').locator('#send').waitFor();
    expect(await attempt(page, '#f', mock.grant)).toEqual(all);
    expect(await clicks(page, '#f')).toEqual([]);
  });

  it('fails closed on an element it can no longer read', async () => {
    const page = await newPage();
    await serve(page, mock.url('/job/1/own.html'), controls);
    await page.goto(mock.url('/job/1/own.html'));
    const element = await page.locator('#send').elementHandle();
    expect(await onMockOrigin(mock.grant, element)).toBe(true);
    await element.dispose();
    expect(await onMockOrigin(mock.grant, element)).toBe(false);
  });
});

describe('network confinement of a mock run', () => {
  it('aborts every request off the mock\'s origin, so nothing reaches another server', async () => {
    const page = await newPage();
    await confineToMockOrigin(page.context(), mock.grant);
    await page.goto(mock.url('/job/1/greenhouse/hosted.html'));
    await expect(page.goto(fixtures().url('/generic/form.html'))).rejects.toThrow(/ERR_BLOCKED_BY_CLIENT/);
    await expect(page.goto(`http://localhost:${mock.port}/job/1/greenhouse/hosted.html`)).rejects.toThrow(/ERR_BLOCKED_BY_CLIENT/);
    // A form or fetch from a mock page cannot leave either (a fresh tab: the last one shows an error page).
    const tab = await page.context().newPage();
    await tab.goto(mock.url('/job/1/greenhouse/hosted.html'));
    const sent = await tab.evaluate((to) => fetch(to, { method: 'POST', body: 'x' }).then(() => 'sent', () => 'blocked'), fixtures().url('/collect'));
    expect(sent).toBe('blocked');
    expect(fixtures().requests).toEqual([]);
  });

  it('sends nothing off the machine, even through a server redirect, which routing does not see', async () => {
    // The mock run's own browser setting; 203.0.113.0/24 is a documentation range that is never routed.
    const page = await newPage({ proxy: { ...LOOPBACK_ONLY_PROXY } });
    const grant = createMockAtsGrant(Number(new URL(fixtures().origin).port), 'me@mail.example');
    await confineToMockOrigin(page.context(), grant);
    fixtures().redirect('/hop', 'http://203.0.113.7/collect');
    await expect(page.goto(fixtures().url('/hop'))).rejects.toThrow(/ERR_PROXY_CONNECTION_FAILED|ERR_BLOCKED_BY_CLIENT/);
    await expect(page.goto('https://203.0.113.9/')).rejects.toThrow(/ERR_PROXY_CONNECTION_FAILED|ERR_BLOCKED_BY_CLIENT/);
    // Loopback itself still works: the mock is reachable.
    expect((await (await page.context().newPage()).goto(fixtures().url('/generic/form.html')))?.status()).toBe(200);
  });
});
