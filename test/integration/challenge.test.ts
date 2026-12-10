import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { useFixtureBrowser } from '../support/browser.ts';
import { startFixtureServer } from '../support/fixture-server.ts';
import type { FixtureServer } from '../support/fixture-server.ts';

const openFixture = useFixtureBrowser();

describe('challenge and injected responses in Chromium', () => {
  let server: FixtureServer;
  beforeAll(async () => {
    server = await startFixtureServer();
  });
  afterEach(() => server.reset());
  afterAll(() => server.close());

  it('serves the Cloudflare/reCAPTCHA-style challenge page', async () => {
    const { page } = await openFixture('/generic/challenge.html', { server });
    expect(await page.title()).toBe('Just a moment...');
    expect(await page.locator('#challenge-form .cf-turnstile').count()).toBe(1);
    expect(await page.locator('.g-recaptcha iframe[title="reCAPTCHA"]').count()).toBe(1);
    await page.frameLocator('iframe[title="reCAPTCHA"]').getByRole('checkbox').waitFor();
  });

  it('shows an injected cf-mitigated response to the browser', async () => {
    server.inject('/generic/form.html', { status: 403, headers: { 'cf-mitigated': 'challenge' } });
    const { response } = await openFixture('/generic/form.html', { server });
    expect(response.status()).toBe(403);
    expect(response.headers()['cf-mitigated']).toBe('challenge');
  });

  it('shows an injected 429 and follows a redirect', async () => {
    server.inject('/limited', { status: 429, body: 'slow down' });
    server.redirect('/moved', '/generic/iframe-embed.html');
    expect((await openFixture('/limited', { server })).response.status()).toBe(429);
    const { page } = await openFixture('/moved', { server });
    expect(page.url()).toBe(server.url('/generic/iframe-embed.html'));
  });
});
