// [R54] The SMB and staffing pack in a browser: each portal's fixture (from a live capture, or for Bullhorn the
// open-source portal's templates) walked in dry-run to review, one page and multi-page, with validation after Next;
// account-based portals (Paycom, ApplicantPro) stop at account-required with the form filled and nothing sent; final,
// sign-in and create-account controls are never pressed, and candidate-only fields are left alone.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hooks as applicantproHooks } from '../../src/drivers/applicantpro/index.ts';
import { applicantproSpec } from '../../src/drivers/applicantpro/spec.ts';
import { bullhorn, notOpen as bullhornClosed } from '../../src/drivers/bullhorn/index.ts';
import ceipalDefault, { applyButton as ceipalApply, ceipal, notOpen } from '../../src/drivers/ceipal/index.ts';
import { hooks as clearcompanyHooks } from '../../src/drivers/clearcompany/index.ts';
import { clearcompanySpec } from '../../src/drivers/clearcompany/spec.ts';
import comeetDefault, { comeet } from '../../src/drivers/comeet/index.ts';
import { freshteam, notOpen as freshteamClosed } from '../../src/drivers/freshteam/index.ts';
import { candidateOnlyReason } from '../../src/drivers/kit/conservative.ts';
import { defineDriver } from '../../src/drivers/kit/define.ts';
import { applyButton as manatalApply, hooks as manatalHooks } from '../../src/drivers/manatal/index.ts';
import { manatalSpec } from '../../src/drivers/manatal/spec.ts';
import { hooks as paycomHooks } from '../../src/drivers/paycom/index.ts';
import { paycomSpec } from '../../src/drivers/paycom/spec.ts';
import { hooks as paycorHooks } from '../../src/drivers/paycor/index.ts';
import { paycorSpec } from '../../src/drivers/paycor/spec.ts';
import zohorecruit, { hooks as zohoHooks } from '../../src/drivers/zohorecruit/index.ts';
import { zohorecruitSpec } from '../../src/drivers/zohorecruit/spec.ts';
import type { AtsDriver, StepResult } from '../../src/types.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { clicks, drive, fast, packContext, packProfile, statuses } from '../support/pack.ts';
import { useFixtureServer } from '../support/use-fixture-server.ts';

const server = useFixtureServer();
const { openFixture } = useFixtureBrowser(server);
const submitted = (ats: string) => server().requests.filter(({ method, path: where }) => method === 'POST' && where === `/${ats}/submitted`);
/** The question every fixture asks that no profile value answers. */
const shift = { 'which shift are you available for': 'Days' };

let temp: string;
let resume: string;
beforeAll(async () => {
  temp = await mkdtemp(path.join(tmpdir(), 'ja-smb-'));
  resume = path.join(temp, 'resume.pdf');
  await writeFile(resume, '%PDF-1.4 fake');
});
afterAll(async () => { await rm(temp, { recursive: true, force: true }); });

const profile = (overrides: Record<string, unknown> = {}) => packProfile({ answers: shift, resume, ...overrides });
const filledSteps = (results: readonly StepResult[]) => results.filter((result) => result.kind === 'filled').map((result) => result.step);

async function dryRun(driver: AtsDriver, fixture: string, overrides: Record<string, unknown> = {}) {
  const { page } = await openFixture(fixture);
  const ctx = packContext(page, driver, { profile: profile(overrides) });
  const results = await drive(driver, ctx);
  return { page, ctx, results };
}

describe('[R54] Zoho Recruit dry run', () => {
  const driver = defineDriver(zohorecruitSpec, { ...zohoHooks, ...fast });

  it('declines the cookies, opens the form from the posting and walks it to review', async () => {
    const { page, results } = await dryRun(driver, '/zohorecruit/apply.html');
    expect(results.at(-1)).toMatchObject({ kind: 'review' });
    expect(filledSteps(results)).toHaveLength(2);
    expect(statuses(results)).toMatchObject({
      'First Name': 'filled', 'Last Name': 'filled', Email: 'filled', Mobile: 'filled', Resume: 'filled', City: 'filled',
      'Which shift are you available for?': 'filled', 'I consent to the processing of my personal data': `skipped: ${candidateOnlyReason}`,
    });
    expect(await page.locator('#zr-email').inputValue()).toBe('taylor@example.com');
    expect(await page.locator('#cookie-banner').isHidden()).toBe(true);
    expect(await clicks(page)).not.toContain('Accept all');
    expect(await page.locator('#zr-consent').isChecked()).toBe(false);
    expect(submitted('zohorecruit')).toEqual([]);
  });

  it('fills the one-page form, and fixes a field rejected after Next', async () => {
    const one = await dryRun(driver, '/zohorecruit/apply.html?one=1');
    expect(filledSteps(one.results)).toHaveLength(1);
    expect(one.results.at(-1)).toMatchObject({ kind: 'review' });
    const rejected = await dryRun(driver, '/zohorecruit/apply.html?reject=1');
    expect(rejected.results.at(-1)).toMatchObject({ kind: 'review' });
    expect(await rejected.page.locator('[data-screen="details"]').isVisible()).toBe(true);
    expect(submitted('zohorecruit')).toEqual([]);
  });

  // Found live: the form shows a skeleton for a while after "I'm interested", and an empty page read as review.
  it('waits for the form to load after opening it before reading the page', async () => {
    const { page } = await openFixture('/zohorecruit/apply.html');
    await page.evaluate(`document.querySelector('button.cw-aply-job-action').addEventListener('click', () => {
      const late = [...document.querySelectorAll('[data-screen="basic"], .cw-submit')];
      for (const element of late) element.style.visibility = 'hidden';
      setTimeout(() => { for (const element of late) element.style.visibility = ''; }, 1500);
    })`);
    const results = await drive(zohorecruit, packContext(page, zohorecruit, { profile: profile() }));
    expect(statuses(results)).toMatchObject({ 'First Name': 'filled', Email: 'filled' });
    expect(results.at(-1)).toMatchObject({ kind: 'review' });
  });

  it('waits for a ready page without a start control, and goes on when it never shows', async () => {
    const open = defineDriver({ ...zohorecruitSpec, start: undefined }, { ...zohoHooks, ...fast });
    expect((await dryRun(open, '/zohorecruit/apply.html?screen=basic')).results.at(-1)).toMatchObject({ kind: 'review' });
    const never = defineDriver({ ...zohorecruitSpec, ready: ['#never-shown'] }, { ...zohoHooks, ...fast });
    expect((await dryRun(never, '/zohorecruit/apply.html')).results.at(-1)).toMatchObject({ kind: 'review' });
  });

  it('asks for a required answer the profile does not have', async () => {
    const { results } = await dryRun(driver, '/zohorecruit/apply.html?one=1', { answers: {} });
    expect(results.at(-1)).toMatchObject({ kind: 'needs-input', questions: [expect.objectContaining({ label: 'Which shift are you available for?' })] });
  });
});

describe('[R54] Manatal dry run', () => {
  const driver = defineDriver(manatalSpec, { ...manatalHooks, ...fast });

  it('fills the untied "Full Name:" rows by their labels and leaves the terms box to the candidate', async () => {
    const { page, results } = await dryRun(driver, '/manatal/apply.html');
    expect(results.at(-1)).toMatchObject({ kind: 'review' });
    expect(statuses(results)).toMatchObject({ 'Full Name:': 'filled', 'Email:': 'filled', 'Phone:': 'filled', 'Resume:': 'filled', 'Which shift are you available for?:': 'filled' });
    expect(await page.locator('#field1046764').inputValue()).toBe('Taylor Example');
    expect(await page.locator('#terms').isChecked()).toBe(false);
    expect(await page.locator('#submit-id-submit').innerText()).toBe('Apply');
    // What the submission gate (R17) presses: the Apply that sends, on show.
    expect(await manatalApply(page).count()).toBe(1);
    expect(submitted('manatal')).toEqual([]);
  });

  it('walks the one-page form and recovers from a rejected phone', async () => {
    expect((await dryRun(driver, '/manatal/apply.html?one=1')).results.at(-1)).toMatchObject({ kind: 'review' });
    expect((await dryRun(driver, '/manatal/apply.html?reject=1')).results.at(-1)).toMatchObject({ kind: 'review' });
    expect(submitted('manatal')).toEqual([]);
  });
});

describe('[R54] Comeet dry run', () => {
  const driver = comeet({ ...fast });

  it('opens the application frame from the posting and walks it there, consent left alone', async () => {
    const { page, ctx, results } = await dryRun(driver, '/comeet/posting.html');
    expect(results.at(-1)).toMatchObject({ kind: 'review' });
    expect(ctx.frame?.url()).toContain('/comeet/apply.html');
    expect(statuses(results)).toMatchObject({
      'First name': 'filled', Email: 'filled', Phone: 'filled', Resume: 'filled',
      'Are you legally authorized to work in the United States?': 'filled', 'Which shift are you available for?': 'filled',
    });
    const frame = page.frameLocator('iframe');
    expect(await frame.locator('#gdprConsent').isChecked()).toBe(false);
    expect(await frame.locator('button.applyButton').innerText()).toBe('Submit application');
    expect(submitted('comeet')).toEqual([]);
  });

  it('walks the form where it is, multi-page with a rejected phone', async () => {
    const { results } = await dryRun(driver, '/comeet/apply.html?reject=1');
    expect(filledSteps(results).length).toBeGreaterThanOrEqual(2);
    expect(results.at(-1)).toMatchObject({ kind: 'review' });
  });

  it('with its own timing, walks an application frame detection already chose', async () => {
    const { page } = await openFixture('/comeet/posting.html');
    await page.locator('#apply-frame').evaluate((slot) => { slot.hidden = false; });
    const frame = page.frames().find((candidate) => candidate.url().includes('/comeet/apply.html'))!;
    await frame.locator('#inputFirstName').waitFor();
    const ctx = { ...packContext(page, comeetDefault, { profile: profile() }), frame };
    const results = await drive(comeetDefault, ctx);
    expect(results.at(-1)).toMatchObject({ kind: 'review' });
    expect(await frame.locator('#inputEmail').inputValue()).toBe('taylor@example.com');
  });

  it('walks an application that opens in the page itself', async () => {
    const { page } = await openFixture('/comeet/posting.html');
    await page.evaluate(`{
      const button = document.getElementById('showApplyForm');
      button.removeAttribute('onclick');
      button.addEventListener('click', () => document.body.insertAdjacentHTML('beforeend',
        '<form id="applyForm" name="applyForm"><label for="x-email">Email *</label><input id="x-email" type="email" required>' +
        '<button type="button" class="applyButton">Submit application</button></form>'));
    }`);
    const results = await drive(driver, packContext(page, driver, { profile: profile() }));
    expect(statuses(results)).toMatchObject({ Email: 'filled' });
    expect(results.at(-1)).toMatchObject({ kind: 'review' });
  });

  it('stops for the candidate when the application never opens', async () => {
    const { page } = await openFixture('/comeet/posting.html');
    await page.locator('#showApplyForm').evaluate((button) => button.removeAttribute('onclick'));
    const results = await drive(driver, packContext(page, driver, { profile: profile() }));
    expect(results).toEqual([{ kind: 'blocked', reason: 'challenge', detail: expect.stringContaining('did not open') }]);
  });

  it('stops when the posting shows no Apply button, and presses nothing', async () => {
    const { page } = await openFixture('/comeet/posting.html');
    await page.locator('#showApplyForm').evaluate((button) => { button.hidden = true; });
    const results = await drive(driver, packContext(page, driver, { profile: profile() }));
    expect(results).toEqual([{ kind: 'blocked', reason: 'challenge', detail: expect.stringContaining('did not open') }]);
    expect(await page.locator('#apply-frame').isHidden()).toBe(true);
  });

  it('with its own timing, opens the application from the posting', async () => {
    const { ctx, results } = await dryRun(comeetDefault, '/comeet/posting.html');
    expect(results.at(-1)).toMatchObject({ kind: 'review' });
    expect(ctx.frame?.url()).toContain('/comeet/apply.html');
  });
});

describe('[R54] Freshteam dry run', () => {
  const driver = freshteam({ ...fast });

  it('fills the Rails-named fields by selector and stops at review with the consent left alone', async () => {
    const { page, results } = await dryRun(driver, '/freshteam/apply.html?reject=1');
    expect(results.at(-1)).toMatchObject({ kind: 'review' });
    expect(await page.locator('[id="applicant_lead_attributes[email]"]').inputValue()).toBe('taylor@example.com');
    expect(await page.locator('#consent').isChecked()).toBe(false);
    expect(await page.locator('#submit-button').inputValue()).toBe('Submit Application');
    expect((await dryRun(driver, '/freshteam/apply.html?one=1')).results.at(-1)).toMatchObject({ kind: 'review' });
    expect(submitted('freshteam')).toEqual([]);
  });

  it('stops for the candidate when only "Apply Now" opens the form: the guard refuses that name', async () => {
    const { page, results } = await dryRun(driver, '/freshteam/apply.html?screen=posting');
    expect(results).toEqual([{ kind: 'blocked', reason: 'challenge', detail: freshteamClosed }]);
    expect(await clicks(page)).toEqual([]);
  });
});

describe('[R54] Paycom dry run', () => {
  const driver = defineDriver(paycomSpec, { ...paycomHooks, ...fast });

  it('opens Apply, fills the account dialog and stops at account-required: Continue refused, nothing sent', async () => {
    const { page, ctx, results } = await dryRun(driver, '/paycom/apply.html?screen=posting');
    expect(results.at(-1)).toEqual({ kind: 'blocked', reason: 'account-required', detail: expect.stringContaining('needs a candidate account') });
    expect(results[0]).toMatchObject({ kind: 'filled', step: 'account' });
    expect(statuses(results)).toMatchObject({ 'account.email': 'filled', 'account.person.firstName': 'filled', 'account.contact.email': 'filled' });
    expect(await page.locator('#email').inputValue()).toBe('taylor@example.com');
    expect(await page.locator('#CheckboxOuterID-confirmPrivacyPolicy').getAttribute('aria-checked')).toBe('false');
    expect(await clicks(page)).not.toContain('createAccountNextButton-loadingbutton');
    expect(ctx.warnings).toHaveBeenCalledWith(expect.objectContaining({ status: 'blocked', msg: expect.stringMatching(/^create-account:/) }));
    expect(await driver.accountWall!(page, ctx.target)).toBe(true);
  });

  it('walks the application past the account to review, with a rejected city fixed', async () => {
    const { page, ctx, results } = await dryRun(driver, '/paycom/apply.html?reject=1');
    expect(await driver.accountWall!(page, ctx.target)).toBe(false);
    expect(results.at(-1)).toMatchObject({ kind: 'review' });
    expect(statuses(results)).toMatchObject({ 'Address Line 1': 'filled', City: 'filled', 'Zip Code': 'filled', 'Which shift are you available for?': 'filled' });
    expect(await clicks(page)).not.toEqual(expect.arrayContaining(['top-sign-in', 'top-create-account']));
    expect(submitted('paycom')).toEqual([]);
  });
});

describe('[R54] Paycor dry run', () => {
  const driver = defineDriver(paycorSpec, { ...paycorHooks, ...fast });

  it('fills the candidate\'s own fields, leaves the repeated reference labels and the privacy box, and stops at review', async () => {
    const { page, results } = await dryRun(driver, '/paycor/apply.html?one=1');
    expect(results.at(-1)).toMatchObject({ kind: 'review' });
    expect(statuses(results)).toMatchObject({
      'First Name': 'skipped: label used by more than one field', 'Mobile Phone': 'filled', Address: 'filled', 'Postal Code': 'filled',
      'Which shift are you available for?': 'filled',
    });
    expect(await page.locator('#firstName').inputValue()).toBe('Taylor');
    expect(await page.locator('#gnewotn_input_31').inputValue()).toBe('');
    expect(await page.locator('#ccpa').isChecked()).toBe(false);
    expect(submitted('paycor')).toEqual([]);
  });

  it('walks two steps with a rejected phone', async () => {
    expect((await dryRun(driver, '/paycor/apply.html?reject=1')).results.at(-1)).toMatchObject({ kind: 'review' });
    expect(submitted('paycor')).toEqual([]);
  });
});

describe('[R54] ClearCompany dry run', () => {
  const driver = defineDriver(clearcompanySpec, { ...clearcompanyHooks, ...fast });
  const answers = { ...shift, 'would you like to be considered for other positions now or in the future with this company': 'Yes' };

  it('continues past the first step and stops at review; text opt-in and sign-in left alone', async () => {
    const { page, results } = await dryRun(driver, '/clearcompany/apply.html?reject=1', { answers });
    expect(results.at(-1)).toMatchObject({ kind: 'review' });
    expect(await page.locator('input.email-confirm').inputValue()).toBe('taylor@example.com');
    expect(await page.locator('input[name="sms-opt-in"]:checked').count()).toBe(0);
    expect(await clicks(page)).not.toContain('I Already Have An Account');
    expect(submitted('clearcompany')).toEqual([]);
  });

  it('asks the other-positions question when the profile has no answer', async () => {
    const { results } = await dryRun(driver, '/clearcompany/apply.html');
    expect(results.at(-1)).toMatchObject({ kind: 'needs-input' });
  });
});

describe('[R54] ApplicantPro dry run', () => {
  const driver = defineDriver(applicantproSpec, { ...applicantproHooks, ...fast });

  it('continues with email, types it and stops at account-required: no code asked for', async () => {
    const { page, ctx, results } = await dryRun(driver, '/applicantpro/apply.html?screen=posting');
    expect(results).toEqual([
      { kind: 'filled', step: 'account', fields: [{ key: 'account.email', step: 'account', status: 'filled' }] },
      { kind: 'blocked', reason: 'account-required', detail: expect.stringContaining('needs a candidate account') },
    ]);
    expect(await page.locator('#w-input--92').inputValue()).toBe('taylor@example.com');
    expect(await clicks(page)).not.toContain('auth-continue');
    expect(ctx.warnings).toHaveBeenCalledWith(expect.objectContaining({ status: 'blocked', msg: expect.stringMatching(/^create-account:/) }));
    expect(await driver.accountWall!(page, ctx.target)).toBe(true);
  });

  it('walks the application to review, leaving the signature to the candidate', async () => {
    const { page, results } = await dryRun(driver, '/applicantpro/apply.html?reject=1');
    expect(results.at(-1)).toMatchObject({ kind: 'review' });
    expect(statuses(results)).toMatchObject({ 'Electronic Signature': `mismatch: ${candidateOnlyReason}` });
    expect(await page.locator('#ap-signature').inputValue()).toBe('');
    expect(submitted('applicantpro')).toEqual([]);
  });
});

describe('[R54] Bullhorn dry run', () => {
  const driver = bullhorn({ ...fast });

  it('stops for the candidate when only "Apply Now" opens the modal: the guard refuses that name', async () => {
    const { page, results } = await dryRun(driver, '/bullhorn/apply.html?screen=posting');
    expect(results).toEqual([{ kind: 'blocked', reason: 'challenge', detail: bullhornClosed }]);
    expect(await clicks(page)).toEqual([]);
  });

  it('walks the open apply modal to review, privacy consent left to the candidate', async () => {
    const { page, results } = await dryRun(driver, '/bullhorn/apply.html?reject=1');
    expect(results.at(-1)).toMatchObject({ kind: 'review' });
    expect(statuses(results)).toMatchObject({
      'First Name': 'filled', Email: 'filled', Phone: 'filled', Resume: 'filled', 'Which shift are you available for?': 'filled',
      'I have read and agree to the privacy policy': `mismatch: ${candidateOnlyReason}`,
    });
    expect(await page.locator('#bh-privacy').isChecked()).toBe(false);
    expect((await dryRun(driver, '/bullhorn/apply.html?one=1')).results.at(-1)).toMatchObject({ kind: 'review' });
    expect(submitted('bullhorn')).toEqual([]);
  });
});

describe('[R54] CEIPAL dry run', () => {
  const driver = ceipal({ ...fast });

  it('stops for the candidate when only "Apply Now" opens the guest form: the guard refuses that name', async () => {
    const { page, results } = await dryRun(driver, '/ceipal/apply.html?screen=posting');
    expect(results).toEqual([{ kind: 'blocked', reason: 'challenge', detail: notOpen }]);
    expect(await clicks(page)).toEqual([]);
  });

  it('fills the open guest form by id, leaving the captcha and terms, and never uses Easy Apply', async () => {
    const { page, results } = await dryRun(driver, '/ceipal/apply.html?reject=1');
    expect(results.at(-1)).toMatchObject({ kind: 'review' });
    expect(await page.locator('#easy_mobile_number').inputValue()).not.toBe('');
    // The address input, whose label the phone's names: filled with the address by its own id.
    expect(await page.locator('#_method').inputValue()).toBe((packProfile() as { address: { line1: string } }).address.line1);
    expect(await page.locator('#captcha-code-2').inputValue()).toBe('');
    expect(await page.locator('#terms_conditions').isChecked()).toBe(false);
    expect(await clicks(page)).not.toContain('apply_with_registration_btn');
    expect((await dryRun(driver, '/ceipal/apply.html?one=1')).results.at(-1)).toMatchObject({ kind: 'review' });
    // What the submission gate (R17) presses: the guest form's own Apply, on show.
    expect(await ceipalApply(page).count()).toBe(1);
    expect(submitted('ceipal')).toEqual([]);
  });

  it('opens the guest form itself when its opener has another name', async () => {
    const { page } = await openFixture('/ceipal/apply.html?screen=posting');
    await page.locator('a.showAtsApply').evaluate((link) => { link.textContent = 'View the form'; });
    const results = await drive(ceipalDefault, packContext(page, ceipalDefault, { profile: profile() }));
    expect(results.at(-1)).toMatchObject({ kind: 'review' });
    expect(await page.locator('#easy_email').inputValue()).toBe('taylor@example.com');
  });

  it('stops when no opener shows, and passes on a failure that is not the guard\'s', async () => {
    const hidden = await openFixture('/ceipal/apply.html?screen=posting');
    await hidden.page.locator('a.showAtsApply').evaluate((link) => { link.hidden = true; });
    expect(await drive(driver, packContext(hidden.page, driver, { profile: profile() }))).toEqual([{ kind: 'blocked', reason: 'challenge', detail: notOpen }]);
    const { page } = await openFixture('/ceipal/apply.html?screen=posting');
    const ctx = packContext(page, driver, { profile: profile() });
    await expect(drive(driver, { ...ctx, guard: async () => { throw new Error('browser closed'); } })).rejects.toThrow('browser closed');
  });
});
