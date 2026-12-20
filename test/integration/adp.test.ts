// [R49] ADP Workforce Now in a browser: Apply opens the application from the job description (the cookie
// banner refused first); its name-and-email step stops a dry run at account-required with the form filled and
// no code sent; a verified session walks the application to its review page.
import { describe, expect, it } from 'vitest';
import adp, { hooks } from '../../src/drivers/adp/index.ts';
import { adpSpec } from '../../src/drivers/adp/spec.ts';
import { defineDriver } from '../../src/drivers/kit/define.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { clicks, drive, fast, packContext, packProfile, statuses } from '../support/pack.ts';
import { useFixtureServer } from '../support/use-fixture-server.ts';

const server = useFixtureServer();
const { openFixture } = useFixtureBrowser(server);
const driver = defineDriver(adpSpec, { ...hooks, ...fast });
const submitted = () => server().requests.filter(({ method, path }) => method === 'POST' && path === '/adp/submitted');
const profile = packProfile({ answers: { 'how many years of banking experience do you have': '3' } });

describe('[R49] ADP dry run', () => {
  it('opens the application and stops at account-required on its code step, names and email typed, nothing sent', async () => {
    const { page } = await openFixture('/adp/apply.html?login=1');
    expect(await adp.confirm(page)).toBe(true);
    const ctx = packContext(page, driver, { profile });
    const results = await drive(driver, ctx);
    expect(results).toEqual([
      { kind: 'filled', step: 'account', fields: [
        { key: 'account.email', step: 'account', status: 'filled' },
        { key: 'account.person.firstName', step: 'account', status: 'filled' },
        { key: 'account.person.lastName', step: 'account', status: 'filled' },
      ] },
      { kind: 'blocked', reason: 'account-required', detail: expect.stringContaining('needs a candidate account') },
    ]);
    expect(await page.locator('#guestEmail').inputValue()).toBe('taylor@example.com');
    expect(await page.locator('#guestFirstName').inputValue()).toBe('Taylor');
    // The banner refused, Apply opened the application, Continue (which mails the code) was never pressed.
    expect(await clicks(page)).toEqual(['onetrust-reject-all-handler', 'recruitment_jobDescription_apply']);
    expect(await page.locator('#onetrust-banner-sdk').isHidden()).toBe(true);
    expect(ctx.warnings).toHaveBeenCalledWith(expect.objectContaining({ status: 'blocked', msg: expect.stringMatching(/^create-account:/) }));
  });

  it('walks a verified session through its steps to the review page', async () => {
    const { page } = await openFixture('/adp/apply.html');
    const results = await drive(driver, packContext(page, driver, { profile }));
    expect(results.at(-1)).toEqual({ kind: 'review', step: 'review' });
    expect(statuses(results)).toMatchObject({ 'First Name': 'filled', 'Mobile Number': 'filled', 'How many years of banking experience do you have?': 'filled' });
    expect(await clicks(page)).not.toContain('recruitment_login_recaptcha');
    expect(submitted()).toEqual([]);
  });

  it('fixes a field the page rejects after Next', async () => {
    const { page } = await openFixture('/adp/apply.html?reject=1');
    const results = await drive(driver, packContext(page, driver, { profile }));
    expect(results.at(-1)).toMatchObject({ kind: 'review' });
    expect(submitted()).toEqual([]);
  });

  it('asks for the question the profile cannot answer', async () => {
    const { page } = await openFixture('/adp/apply.html');
    const results = await drive(driver, packContext(page, driver, { profile: packProfile() }));
    expect(results.at(-1)).toMatchObject({
      kind: 'needs-input', questions: [expect.objectContaining({ label: 'How many years of banking experience do you have?' })],
    });
  });
});
