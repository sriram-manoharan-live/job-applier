// [R49] SAP SuccessFactors in a browser, dry run: the posting's Apply opens the sign-in, where the run fills the form
// and stops at account-required (a reCAPTCHA there changes nothing); an RMK posting on the employer's own domain stops
// before its Apply Now; the application behind the sign-in asks the data privacy statement once per company, then walks
// its pages (validation after Next included) to review without pressing Apply.
import type { Page } from 'playwright';
import { describe, expect, it, vi } from 'vitest';
import { createActionGuard } from '../../src/browser/guard.ts';
import { accountStep } from '../../src/drivers/kit/account.ts';
import { createSuccessfactorsDriver } from '../../src/drivers/successfactors/index.ts';
import { companyOf, consentKey } from '../../src/drivers/successfactors/consent.ts';
import { successfactorsSpec } from '../../src/drivers/successfactors/spec.ts';
import { createMemoryKeychain } from '../../src/secrets/index.ts';
import type { AccountServices, RunMode } from '../../src/types.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { clicks, drive, fast, packContext, packProfile, statuses } from '../support/pack.ts';
import { useFixtureServer } from '../support/use-fixture-server.ts';

const server = useFixtureServer();
const { openFixture } = useFixtureBrowser(server);
const driver = createSuccessfactorsDriver(fast);
const company = 'quillfeatherP';
const yes = { [consentKey(company)]: 'Yes', 'are you legally authorized to work in the united states': 'Yes' };
const submitted = () => server().requests.filter(({ method, path }) => method === 'POST' && path.startsWith('/successfactors/submitted'));
/** A page script that makes a statement's Accept do nothing (a copy without its handler). */
const neuter = (dialog: string) => `(() => { const accept = document.querySelector('${dialog} [data-dpcs="accept"]'); accept.replaceWith(accept.cloneNode(true)); })()`;
const posted = () => server().requests.filter(({ method }) => method === 'POST');

/** A context whose guard knows the driver's page steps, as the engine builds it. */
function context(page: Page, options: { profile?: Record<string, unknown>; mode?: RunMode; account?: AccountServices } = {}) {
  const ctx = packContext(page, driver, { profile: options.profile ?? packProfile(), target: { tenant: company, jobId: '108309' }, ...options });
  const mode = options.mode ?? 'dry-run';
  const warnings = vi.fn<(event: unknown) => void>();
  return { ...ctx, mode, warnings, guard: createActionGuard({ mode, logger: { warn: warnings }, dangerousActions: driver.dangerousActions, formNavigation: driver.formNavigation }) };
}

describe('[R49] SuccessFactors account rule (dry run)', () => {
  it('opens the sign-in from the posting, fills it and stops at account-required, nothing sent', async () => {
    const { page } = await openFixture('/successfactors/apply.html');
    expect(await driver.confirm(page)).toBe(true);
    const ctx = context(page);
    const results = await drive(driver, ctx);
    expect(results.at(-1)).toEqual({ kind: 'blocked', reason: 'account-required', detail: expect.stringContaining('needs a candidate account') });
    expect(statuses(results)).toEqual({ 'account.email': 'filled', 'account.password': 'filled' });
    expect(await page.locator('#username').inputValue()).toBe('taylor@example.com');
    // Apply (a page step) was pressed; Sign In never was.
    expect(await clicks(page)).toEqual(['applyButton_top']);
    expect(ctx.warnings).toHaveBeenCalledWith(expect.objectContaining({ msg: 'sign-in: Dangerous action refused in dry-run' }));
    expect(posted()).toEqual([]);
    expect(await driver.accountWall!(page, ctx.target)).toBe(true);
  });

  it('stops the same way when the sign-in has a reCAPTCHA, which is never touched', async () => {
    const { page } = await openFixture('/successfactors/apply.html?captcha=1');
    const results = await drive(driver, context(page));
    expect(results.at(-1)).toMatchObject({ kind: 'blocked', reason: 'account-required' });
    expect(await page.locator('.g-recaptcha').isVisible()).toBe(true);
    expect(await clicks(page)).toEqual(['applyButton_top']);
  });

  it('fills the create-account form but never opens the privacy statement or creates the account', async () => {
    const { page } = await openFixture('/successfactors/apply.html?screen=register');
    const results = await drive(driver, context(page));
    expect(results.at(-1)).toMatchObject({ kind: 'blocked', reason: 'account-required' });
    expect(statuses(results)).toMatchObject({
      'account.email': 'filled', 'account.password': 'filled', 'account.verifyPassword': 'filled', 'account.contact.email': 'filled',
      'account.person.firstName': 'filled', 'account.person.lastName': 'filled', 'account.contact.phone': 'filled', 'account.address.country': 'filled',
    });
    expect(await page.locator('#fbclc_country').inputValue()).toBe('US');
    // The placeholder keeps to the site's 18-character password policy.
    expect(await page.locator('#fbclc_pwd').inputValue()).toBe('Dry-run-placeholde');
    expect(await page.locator('#fbclc_dpcsId').inputValue()).toBe('');
    expect(await clicks(page)).toEqual([]);
    expect(posted()).toEqual([]);
  });

  it('stops an RMK posting on the employer\'s domain at its Apply Now, which it never presses', async () => {
    const { page } = await openFixture('/successfactors/rmk.html');
    expect(await driver.confirm(page)).toBe(true);
    const results = await drive(driver, { ...context(page), target: { ats: 'generic', jobId: 'g-1', applyUrl: page.url() } });
    expect(results).toEqual([{ kind: 'blocked', reason: 'account-required', detail: expect.stringContaining('Press Apply Now in the browser window') }]);
    expect(page.url()).toBe(server().url('/successfactors/rmk.html'));
    expect(server().requests.filter(({ path }) => path.startsWith('/talentcommunity'))).toEqual([]);
    expect(posted()).toEqual([]);
  });
});

describe('[R49] SuccessFactors application (signed in, dry run)', () => {
  it('asks the data privacy statement first, without accepting it', async () => {
    const { page } = await openFixture('/successfactors/apply.html?screen=application');
    const results = await drive(driver, context(page));
    expect(results.at(-1)).toEqual({ kind: 'needs-input', step: expect.any(String), questions: [expect.objectContaining({
      key: consentKey(company), type: 'radio', options: ['Yes', 'No'], label: expect.stringContaining(company),
    })] });
    expect(await page.locator('#applicationDpcs').isVisible()).toBe(true);
    expect(await clicks(page)).toEqual([]);
  });

  it('accepts it on the candidate\'s saved yes for this company, walks every page and stops at review', async () => {
    const { page } = await openFixture('/successfactors/apply.html?screen=application');
    const results = await drive(driver, context(page, { profile: packProfile({ answers: yes }) }));
    expect(results.at(-1)).toEqual({ kind: 'review', step: 'review' });
    expect(statuses(results)).toMatchObject({
      'First Name:': 'filled', 'Last Name:': 'filled', 'Email Address:': 'filled', 'Retype Email Address:': 'filled',
      'Cell Phone:': 'filled', 'City:': 'filled', 'Country/Region of Residence:': 'filled',
      'Are you legally authorized to work in the United States?': 'filled',
      'Electronic Signature:': expect.stringContaining('skipped'),
    });
    expect(await page.locator('#esignature').inputValue()).toBe('');
    expect(await page.evaluate('window.__fixture.model.dpcs')).toBe('accept');
    // Accept, then Next twice; Apply and Save Draft never.
    expect(await clicks(page)).toEqual(['Accept', 'Next', 'Next']);
    expect(submitted()).toEqual([]);
  });

  it('never accepts after a saved no: the statement stays for the candidate at review', async () => {
    const { page } = await openFixture('/successfactors/apply.html?screen=application');
    const results = await drive(driver, context(page, { profile: packProfile({ answers: { [consentKey(company)]: 'No' } }) }));
    expect(results.at(-1)).toMatchObject({ kind: 'review' });
    expect(statuses(results)).toEqual({ 'Data privacy statement': expect.stringContaining(`declined ${company}`) });
    expect(await page.locator('#applicationDpcs').isVisible()).toBe(true);
    expect(await clicks(page)).toEqual([]);
  });

  it('asks again at another company: one company\'s answer is not another\'s', async () => {
    const { page } = await openFixture('/successfactors/apply.html?screen=application');
    const results = await drive(driver, context(page, { profile: packProfile({ answers: { [consentKey('otherP')]: 'Yes' } }) }));
    expect(results.at(-1)).toMatchObject({ kind: 'needs-input', questions: [expect.objectContaining({ key: consentKey(company) })] });
  });

  it('fixes a field the page rejects after Next', async () => {
    const { page } = await openFixture('/successfactors/apply.html?screen=application&reject=1');
    const results = await drive(driver, context(page, { profile: packProfile({ answers: yes }) }));
    expect(results.at(-1)).toEqual({ kind: 'review', step: 'review' });
    expect(await page.locator('#cellPhone-error').isHidden()).toBe(true);
    expect(submitted()).toEqual([]);
  });

  it('ticks a statement box on the form on the saved yes, and asks for it without one', async () => {
    const answered = await openFixture('/successfactors/apply.html?screen=application&consentbox=1');
    const results = await drive(driver, context(answered.page, { profile: packProfile({ answers: yes }) }));
    expect(results.at(-1)).toMatchObject({ kind: 'review' });
    expect(await answered.page.locator('#privacyAgree').isChecked()).toBe(true);

    const fresh = await openFixture('/successfactors/apply.html?screen=application&consentbox=1');
    const asked = await drive(driver, context(fresh.page, { profile: packProfile({ answers: { 'are you legally authorized to work in the united states': 'Yes' } }) }));
    expect(asked.at(-1)).toMatchObject({ kind: 'needs-input', questions: [expect.objectContaining({ key: consentKey(company) })] });
    expect(await fresh.page.locator('#privacyAgree').isChecked()).toBe(false);
  });

  it('stops at review when the statement does not close after Accept', async () => {
    const { page } = await openFixture('/successfactors/apply.html?screen=application');
    await page.evaluate(neuter('#applicationDpcs'));
    const results = await drive(driver, context(page, { profile: packProfile({ answers: yes }) }));
    expect(results.at(-1)).toMatchObject({ kind: 'review' });
    expect(statuses(results)).toEqual({ 'Data privacy statement': expect.stringContaining('did not close') });
  });

  it('knows the company by its form\'s id, else its URL\'s, else the target\'s tenant or host', async () => {
    const { page } = await openFixture('/successfactors/apply.html');
    const target = { applyUrl: 'https://jobs.acme.example/job/1' };
    expect(await companyOf(page, target)).toBe(company);
    await page.goto('/successfactors/rmk.html?company=acmeP');
    expect(await companyOf(page, target)).toBe('acmeP');
    await page.goto('/successfactors/rmk.html?career_company=acme_2');
    expect(await companyOf(page, target)).toBe('acme_2');
    await page.goto('/successfactors/rmk.html?company=not%20an%20id');
    expect(await companyOf(page, { ...target, tenant: 'tenantP' })).toBe('tenantP');
    expect(await companyOf(page, target)).toBe('jobs.acme.example');
  });

  it('leaves a required e-signature to the candidate at review', async () => {
    const { page } = await openFixture('/successfactors/apply.html?screen=review&sign=1');
    const results = await drive(driver, context(page, { profile: packProfile({ answers: yes }) }));
    expect(results.at(-1)).toMatchObject({ kind: 'review' });
    expect(await page.locator('#esignature').inputValue()).toBe('');
  });
});

describe('[R49] SuccessFactors account creation (live, after the candidate\'s yes)', () => {
  it('fills the form, accepts the statement in its dialog and keeps an 18-character password in the Keychain', async () => {
    let created = 0;
    server().route('POST', '/successfactors/apply.html', (_req, res) => {
      created += 1;
      res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>Signed in</title><p>Welcome</p>');
    });
    const keychain = createMemoryKeychain(() => undefined);
    const services: AccountServices = { keychain: () => keychain, confirmCreate: async () => true, verificationEmail: async () => ({ kind: 'ask-candidate' }) };
    const { page } = await openFixture('/successfactors/apply.html?screen=sign-in');
    const ctx = context(page, { mode: 'live', account: services });
    const result = await accountStep(ctx, successfactorsSpec.account!, fast.account);
    expect(result).toMatchObject({ advanced: true });
    expect(result.fields).toEqual(expect.arrayContaining([
      { key: 'account.consent', step: 'account', status: 'filled' },
      expect.objectContaining({ key: 'account.address.country', status: 'filled' }),
    ]));
    expect(created).toBe(1);
    expect(await keychain.getPassword(`${new URL(page.url()).hostname}/${company.toLowerCase()}`)).toMatch(/^.{18}$/);
  });

  it('stops, forgetting the password, when the statement does not open, and reports one that does not close', async () => {
    const services = (keychain = createMemoryKeychain(() => undefined)): AccountServices =>
      ({ keychain: () => keychain, confirmCreate: async () => true, verificationEmail: async () => ({ kind: 'ask-candidate' }) });
    const missing = await openFixture('/successfactors/apply.html?screen=register');
    await missing.page.evaluate("document.getElementById('registerDpcs').remove()");
    const keychain = createMemoryKeychain(() => undefined);
    const gone = await accountStep(context(missing.page, { mode: 'live', account: services(keychain) }), successfactorsSpec.account!, fast.account);
    expect(gone).toMatchObject({ blocked: expect.stringContaining('could not be filled') });
    expect(gone.fields).toContainEqual({ key: 'account.consent', step: 'account', status: 'mismatch', reason: 'the terms did not open or close' });
    expect(await keychain.getPassword(`${new URL(missing.page.url()).hostname}/${company.toLowerCase()}`)).toBeNull();

    const stuck = await openFixture('/successfactors/apply.html?screen=register');
    // An Accept that does nothing: the statement stays open.
    await stuck.page.evaluate(neuter('#registerDpcs'));
    const open = await accountStep(context(stuck.page, { mode: 'live', account: services() }), successfactorsSpec.account!, fast.account);
    expect(open.fields).toContainEqual(expect.objectContaining({ key: 'account.consent', status: 'mismatch' }));
    expect(posted()).toEqual([]);
  });

  it('stops for the candidate when the sign-in shows a reCAPTCHA', async () => {
    const keychain = createMemoryKeychain(() => undefined);
    const services: AccountServices = { keychain: () => keychain, confirmCreate: async () => true, verificationEmail: async () => ({ kind: 'ask-candidate' }) };
    const { page } = await openFixture('/successfactors/apply.html?screen=sign-in&captcha=1');
    const result = await accountStep(context(page, { mode: 'live', account: services }), successfactorsSpec.account!, fast.account);
    expect(result).toEqual({ fields: [], blocked: expect.stringContaining('not a robot') });
    expect(posted()).toEqual([]);
  });
});
