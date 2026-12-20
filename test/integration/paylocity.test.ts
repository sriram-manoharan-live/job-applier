// [R49] Paylocity in a browser: its three-step fixture (from a live capture) walked in dry-run to review,
// with validation after Next, the forced resume dialog and the candidate's signature left to them.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defineDriver } from '../../src/drivers/kit/define.ts';
import paylocity, { hooks } from '../../src/drivers/paylocity/index.ts';
import { paylocitySpec } from '../../src/drivers/paylocity/spec.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { clicks, drive, fast, packContext, packProfile, statuses } from '../support/pack.ts';
import { useFixtureServer } from '../support/use-fixture-server.ts';

const server = useFixtureServer();
const { openFixture } = useFixtureBrowser(server);
const driver = defineDriver(paylocitySpec, { ...hooks, ...fast });
const profile = (overrides: Record<string, unknown> = {}) => packProfile({ answers: { 'which shift are you available for': 'Days' }, ...overrides });
const submitted = () => server().requests.filter(({ method, path: where }) => method === 'POST' && where === '/paylocity/submitted');

let temp: string;
beforeEach(async () => { temp = await mkdtemp(path.join(tmpdir(), 'ja-pcty-')); });
afterEach(async () => { await rm(temp, { recursive: true, force: true }); });

describe('[R49] Paylocity dry run', () => {
  it('walks all three steps by automation id and its state select, then stops at the signature for the candidate', async () => {
    const { page } = await openFixture('/paylocity/apply.html');
    expect(await paylocity.confirm(page)).toBe(true);
    const results = await drive(driver, packContext(page, driver, { profile: profile() }));
    expect(results.at(-1)).toEqual({ kind: 'review', step: '3-acknowledgements' });
    expect(results.filter((result) => result.kind === 'filled').map((result) => result.step))
      .toEqual(['1-information', '2-application-questions', '3-acknowledgements']);
    expect(statuses(results)).toMatchObject({
      infoFirstName: 'filled', infoEmail: 'filled', infoCellPhone: 'filled', 'Address Line 1': 'filled',
      'State Select a state': 'filled', 'Country United States': 'filled',
      'Are you legally authorized to work in the United States?': 'filled',
      'Electronic Signature': 'mismatch: only you can sign or agree to this: do it yourself',
    });
    expect(await page.locator('[data-automation-id="public-site-address-us-state-input-base"] .input-select-input-single-value').innerText()).toBe('OH');
    expect(await page.locator('[id="acknowledgements.signature"]').inputValue()).toBe('');
    expect(await clicks(page)).toEqual(expect.arrayContaining(['btn-submit']));
    expect(await page.locator('#btn-submit').innerText()).toBe('Submit Application');
    expect(submitted()).toEqual([]);
  });

  it('fixes a field the page rejects after Next and goes on', async () => {
    const { page } = await openFixture('/paylocity/apply.html?reject=1');
    const results = await drive(driver, packContext(page, driver, { profile: profile() }));
    expect(results.at(-1)).toMatchObject({ kind: 'review' });
    expect(await page.locator('[data-screen="acknowledgements"]').isVisible()).toBe(true);
    expect(submitted()).toEqual([]);
  });

  it('uploads the resume where the tenant asks for it before the form', async () => {
    const resume = path.join(temp, 'resume.pdf');
    await writeFile(resume, '%PDF-1.4 fake');
    const { page } = await openFixture('/paylocity/apply.html?force=1');
    const results = await drive(driver, packContext(page, driver, { profile: profile({ resume }) }));
    // The dialog's upload has no label of its own: it is the first field read, mapped by its selector.
    expect(statuses(results)).toMatchObject({ 'field-1': 'filled' });
    expect(await page.locator('#forceUploadResumeModal').isHidden()).toBe(true);
    expect(results.at(-1)).toMatchObject({ kind: 'review' });
  });

  it('asks for the state when the profile has none it can pick', async () => {
    const { page } = await openFixture('/paylocity/apply.html');
    const results = await drive(driver, packContext(page, driver, { profile: profile({ address: undefined }) }));
    expect(results.at(-1)).toMatchObject({ kind: 'needs-input' });
  });
});
