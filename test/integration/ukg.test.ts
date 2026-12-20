// [R49] UKG in a browser: the sign-in screen stops a dry run at account-required with the form filled and
// nothing sent; signed in, its application is walked to review, with validation after Next and the
// candidate's electronic signature left to them.
import { describe, expect, it } from 'vitest';
import { defineDriver } from '../../src/drivers/kit/define.ts';
import { dryRunPassword } from '../../src/drivers/kit/account.ts';
import ukg, { hooks } from '../../src/drivers/ukg/index.ts';
import { ukgSpec } from '../../src/drivers/ukg/spec.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { clicks, drive, fast, packContext, packProfile, statuses } from '../support/pack.ts';
import { useFixtureServer } from '../support/use-fixture-server.ts';

const server = useFixtureServer();
const { openFixture } = useFixtureBrowser(server);
const driver = defineDriver(ukgSpec, { ...hooks, ...fast });
const submitted = () => server().requests.filter(({ method, path }) => method === 'POST' && path === '/ukg/submitted');
const profile = packProfile({ answers: { 'how did you hear about this position': 'Career site' } });

describe('[R49] UKG dry run', () => {
  it('stops at account-required on the sign-in screen, the email and a placeholder typed, nothing sent', async () => {
    const { page } = await openFixture('/ukg/apply.html?screen=account');
    const ctx = packContext(page, driver, { profile });
    expect(await ukg.accountWall!(page, ctx.target)).toBe(true);
    const results = await drive(driver, ctx);
    expect(results).toEqual([
      { kind: 'filled', step: 'account', fields: [
        { key: 'account.email', step: 'account', status: 'filled' },
        { key: 'account.password', step: 'account', status: 'filled' },
      ] },
      { kind: 'blocked', reason: 'account-required', detail: expect.stringContaining('needs a candidate account') },
    ]);
    expect(await page.locator('#username').inputValue()).toBe('taylor@example.com');
    expect(await page.locator('#password').inputValue()).toBe(dryRunPassword);
    // The guard refused Continue: the page never saw it pressed.
    expect(await clicks(page)).toEqual([]);
    expect(ctx.warnings).toHaveBeenCalledWith(expect.objectContaining({ status: 'blocked', msg: expect.stringMatching(/^sign-in:/) }));
  });

  it('walks the signed-in application to its review page, leaving the signature to the candidate', async () => {
    const { page } = await openFixture('/ukg/apply.html');
    expect(await ukg.confirm(page)).toBe(true);
    const ctx = packContext(page, driver, { profile });
    expect(await ukg.accountWall!(page, ctx.target)).toBe(false);
    const results = await drive(driver, ctx);
    expect(results.at(-1)).toEqual({ kind: 'review', step: '3-field-engineer-review-and-submit' });
    expect(statuses(results)).toMatchObject({
      'First Name': 'filled', 'Phone Number': 'filled', 'Are you legally authorized to work in the United States?': 'filled',
    });
    expect(await page.locator('#Signature').inputValue()).toBe('');
    expect(submitted()).toEqual([]);
  });

  it('fixes a field the page rejects after Next', async () => {
    const { page } = await openFixture('/ukg/apply.html?reject=1');
    const results = await drive(driver, packContext(page, driver, { profile }));
    expect(results.at(-1)).toMatchObject({ kind: 'review' });
    expect(await page.locator('[data-screen="review"]').isVisible()).toBe(true);
    expect(submitted()).toEqual([]);
  });
});
