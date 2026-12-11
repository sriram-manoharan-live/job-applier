import { describe, expect, it } from 'vitest';
import { detectChallenge } from '../../src/browser/challenge.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { useFixtureServer } from '../support/use-fixture-server.ts';


const server = useFixtureServer();
const { newPage, openFixture } = useFixtureBrowser(server);

describe('challenge and injected responses in Chromium', () => {

  it('serves the Cloudflare/reCAPTCHA-style challenge page', async () => {
    const { page, response } = await openFixture('/generic/challenge.html');
    expect(await page.title()).toBe('Just a moment...');
    expect(await page.locator('#challenge-form .cf-turnstile').count()).toBe(1);
    expect(await page.locator('.g-recaptcha iframe[title="reCAPTCHA"]').count()).toBe(1);
    await page.frameLocator('iframe[title="reCAPTCHA"]').getByRole('checkbox').waitFor();
    expect(await detectChallenge(page, response)).toBe('challenge');
    expect(server().requests.filter(({ path }) => path === '/generic/challenge.html')).toHaveLength(1);
  });

  it('shows an injected cf-mitigated response to the browser', async () => {
    server().inject('/generic/form.html', { status: 403, headers: { 'cf-mitigated': 'challenge' } });
    const { page, response } = await openFixture('/generic/form.html');
    expect(response.status()).toBe(403);
    expect(response.headers()['cf-mitigated']).toBe('challenge');
    expect(await detectChallenge(page, response)).toBe('challenge');
    expect(server().requests.filter(({ path }) => path === '/generic/form.html')).toHaveLength(1);
  });

  it('shows an injected 429 and follows a redirect', async () => {
    server().inject('/limited', { status: 429, body: 'slow down' });
    server().redirect('/moved', '/generic/iframe-embed.html');
    const limited = await openFixture('/limited');
    expect(limited.response.status()).toBe(429);
    expect(await detectChallenge(limited.page, limited.response)).toBe('challenge');
    expect(server().requests.filter(({ path }) => path === '/limited')).toHaveLength(1);
    const { page } = await openFixture('/moved');
    expect(page.url()).toBe(server().url('/generic/iframe-embed.html'));
  });

  it.each([
    ['<iframe title="reCAPTCHA"></iframe>', 'captcha'],
    ['<h1>Verify that you are human</h1><iframe title="reCAPTCHA"></iframe>', 'captcha'],
    ['<form><input type="password"><button type="submit">Log in</button></form>', 'login-required'],
    ['<div role="dialog"><form><input type="password" autocomplete="current-password"><button>Continue</button></form></div>', 'login-required'],
    ['<main data-interstitial>Please wait</main>', 'challenge'],
    ['<h1>Verify that you are human</h1>', 'challenge'],
  ] as const)('detects a local interstitial with reason %s', async (body, reason) => {
    server().inject('/interstitial', { status: 200, headers: { 'content-type': 'text/html' }, body });
    const { page, response } = await openFixture('/interstitial');
    expect(await detectChallenge(page, response)).toBe(reason);
    expect(await detectChallenge(page)).toBe(reason);
    expect(server().requests.filter(({ path }) => path === '/interstitial')).toHaveLength(1);
  });

  it.each([
    '<input type="password" autocomplete="new-password"><button>Create Account</button>',
    '<input type="password" autocomplete="current-password">' +
      '<input type="password" autocomplete="new-password"><button>Change Password</button>',
    '<input type="password" autocomplete="current-password"><button>Update account</button>',
    '<input type="password" hidden><button hidden>Log in</button>',
  ])('does not classify account management as a login wall', async (fields) => {
    const page = await newPage();
    await page.setContent(`<form>${fields}</form>`);
    expect(await detectChallenge(page)).toBeUndefined();
  });

  it('ignores subresource and iframe HTTP 429 responses', async () => {
    server().inject('/resource-limit', { status: 429 });
    server().inject('/document', {
      status: 200,
      headers: { 'content-type': 'text/html' },
      body: '<img src="/resource-limit"><iframe src="/resource-limit"></iframe>',
    });
    const page = await newPage();
    const responses = [];
    const image = page.waitForResponse((response) => response.request().resourceType() === 'image');
    const frame = page.waitForResponse((response) => response.url().endsWith('/resource-limit') &&
      response.request().isNavigationRequest());
    responses.push(await page.goto('/document'), await image, await frame);
    for (const response of responses) expect(await detectChallenge(page, response)).toBeUndefined();
  });
});
