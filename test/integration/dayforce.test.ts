// [R49] Dayforce in a browser: applying without an account is taken first; its Candidate Info (with Ant Design
// selects), Questionnaire and Submit steps are walked in dry-run to review; a tenant that requires an account
// stops at account-required with the form filled and nothing sent.
import { describe, expect, it } from 'vitest';
import dayforce, { hooks } from '../../src/drivers/dayforce/index.ts';
import { dayforceSpec } from '../../src/drivers/dayforce/spec.ts';
import { defineDriver } from '../../src/drivers/kit/define.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { clicks, drive, fast, packContext, packProfile, statuses } from '../support/pack.ts';
import { useFixtureServer } from '../support/use-fixture-server.ts';

const server = useFixtureServer();
const { openFixture } = useFixtureBrowser(server);
const driver = defineDriver(dayforceSpec, { ...hooks, ...fast });
const submitted = () => server().requests.filter(({ method, path }) => method === 'POST' && path === '/dayforce/submitted');
const profile = packProfile({ answers: { 'do you hold a current forklift certification': 'Yes' } });

describe('[R49] Dayforce dry run', () => {
  it('applies without an account and walks Candidate Info, Questionnaire and Submit to review', async () => {
    const { page } = await openFixture('/dayforce/apply.html');
    expect(await dayforce.confirm(page)).toBe(true);
    const results = await drive(driver, packContext(page, driver, { profile }));
    expect(results[0]).toEqual({ kind: 'filled', step: 'account', fields: [
      { key: 'account', step: 'account', status: 'skipped', reason: 'applied without an account' },
    ] });
    expect(results.at(-1)).toEqual({ kind: 'review', step: 'review' });
    expect(statuses(results)).toMatchObject({
      'Email Address': 'filled', 'Confirm Email Address': 'filled', 'Mobile Phone Number': 'filled',
      Country: 'filled', 'State/Province': 'filled', 'Do you hold a current forklift certification?': 'filled',
    });
    expect(await page.locator('[test-id="country-selector"] .ant-select-selection-item').innerText()).toBe('United States');
    expect(await page.locator('#state').locator('xpath=ancestor::div[1]').locator('.ant-select-selection-item').innerText()).toBe('Ohio');
    expect(await clicks(page)).toEqual(expect.arrayContaining(['cookie-preferences-banner-reject-button', 'apply-without-account']));
    expect(submitted()).toEqual([]);
  });

  it('fixes a field the page rejects after Next', async () => {
    const { page } = await openFixture('/dayforce/apply.html?reject=1');
    const results = await drive(driver, packContext(page, driver, { profile }));
    expect(results.at(-1)).toMatchObject({ kind: 'review' });
    expect(submitted()).toEqual([]);
  });

  it('stops at account-required where the tenant requires an account, nothing sent', async () => {
    const { page } = await openFixture('/dayforce/apply.html?guest=0&screen=create');
    const ctx = packContext(page, driver, { profile });
    const results = await drive(driver, ctx);
    expect(results.at(-1)).toEqual({ kind: 'blocked', reason: 'account-required', detail: expect.stringContaining('needs a candidate account') });
    expect(statuses(results)).toMatchObject({ 'account.email': 'filled', 'account.password': 'filled', 'account.verifyPassword': 'filled' });
    expect(await clicks(page)).not.toContain('candidate-create-account-submit');
  });
});
