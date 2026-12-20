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

  const frame = (query: string, style: string) =>
    `<iframe title="reCAPTCHA" src="about:blank#/recaptcha/api2/${query}" style="${style}"></iframe>`;

  it.each([
    ['the invisible badge', `<div class="grecaptcha-badge" style="position:fixed;bottom:14px;right:0;width:256px;height:60px">${frame('anchor?size=invisible', 'width:256px;height:60px')}</div>`],
    ['an invisible anchor frame', frame('anchor?ar=1&size=invisible', 'width:256px;height:60px')],
    ['an invisible g-recaptcha container', `<div class="g-recaptcha" data-size="invisible"></div>`],
    ['the idle challenge frame parked off-screen', `<div style="position:absolute;top:-10000px">${frame('bframe', 'width:400px;height:580px')}</div>`],
    ['a display:none frame', frame('anchor', 'display:none')],
    ['a visibility:hidden frame', frame('anchor', 'visibility:hidden;width:300px;height:80px')],
    ['a zero-size frame', frame('anchor', 'width:0;height:0;border:0')],
    ['a hidden g-recaptcha container', '<div class="g-recaptcha" hidden></div>'],
    // [R49] ADP's Continue: invisible reCAPTCHA bound to the button that runs it.
    ['a button invisible reCAPTCHA is bound to', '<button type="button" class="g-recaptcha" data-sitekey="k">Continue</button>'],
    ['a custom-element button it is bound to', '<sdf-button role="button" tabindex="0" class="g-recaptcha" style="display:inline-block">Continue</sdf-button>'],
  ])('does not flag %s', async (_name, body) => {
    const page = await newPage();
    await page.setContent(`<main><form><input></form>${body}</main>`);
    expect(await detectChallenge(page)).toBeUndefined();
  });

  it.each([
    ['a visible checkbox widget', `<div class="g-recaptcha">${frame('anchor?size=normal', 'width:304px;height:78px')}</div>`],
    ['a visible compact frame', frame('anchor?size=compact', 'width:164px;height:144px')],
    ['an on-screen challenge popup beside the badge',
      `<div class="grecaptcha-badge">${frame('anchor?size=invisible', 'width:256px;height:60px')}</div>` +
      frame('bframe', 'position:fixed;top:20px;left:20px;width:400px;height:580px')],
  ])('still flags %s as a captcha', async (_name, body) => {
    const page = await newPage();
    await page.setContent(`<main><form><input></form>${body}</main>`);
    expect(await detectChallenge(page)).toBe('captcha');
  });

  // R49: Lever's apply page carries an invisible hCaptcha; only one a person can see and use is a challenge (R18).
  const hframe = (kind: string, style: string) =>
    `<iframe title="Widget containing checkbox for hCaptcha security challenge" src="about:blank#https://newassets.hcaptcha.com/captcha/v1/static/hcaptcha.html#frame=${kind}" style="${style}"></iframe>`;

  it.each([
    ['an empty h-captcha container', '<div class="h-captcha" data-sitekey="k"></div>'],
    ['an invisible h-captcha container', '<div class="h-captcha" data-size="invisible" style="height:80px"></div>'],
    ['an invisible checkbox frame', hframe('checkbox-invisible', 'width:300px;height:80px')],
    ['an idle challenge frame hidden by its wrapper', `<div style="visibility:hidden">${hframe('challenge', 'width:400px;height:580px')}</div>`],
    ['a zero-size hCaptcha frame', hframe('checkbox', 'width:0;height:0;border:0')],
  ])('[R49] does not flag %s (hCaptcha)', async (_name, body) => {
    const page = await newPage();
    await page.setContent(`<main><form><input></form>${body}</main>`);
    expect(await detectChallenge(page)).toBeUndefined();
  });

  it.each([
    ['a visible checkbox frame', `<div class="h-captcha">${hframe('checkbox', 'width:303px;height:78px')}</div>`],
    ['a visible challenge popup', hframe('challenge', 'position:fixed;top:20px;left:20px;width:400px;height:580px')],
    ['a sized h-captcha container', '<div class="h-captcha" style="width:303px;height:78px"></div>'],
  ])('[R49] still flags %s as a captcha (hCaptcha)', async (_name, body) => {
    const page = await newPage();
    await page.setContent(`<main><form><input></form>${body}</main>`);
    expect(await detectChallenge(page)).toBe('captcha');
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
