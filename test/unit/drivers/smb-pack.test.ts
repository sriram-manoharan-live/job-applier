// [R54] The SMB and staffing pack (Zoho Recruit, Manatal, Comeet, Freshteam, Paycom, Paycor, ClearCompany, ApplicantPro,
// Bullhorn, CEIPAL): URL rules and near misses, targets and how their URLs are kept, markers, field maps, button classes,
// dangerous and account controls, verification senders, and the destinations the resolver recognises.
import { describe, expect, it } from 'vitest';
import applicantpro from '../../../src/drivers/applicantpro/index.ts';
import { applicantproSpec } from '../../../src/drivers/applicantpro/spec.ts';
import bullhorn from '../../../src/drivers/bullhorn/index.ts';
import { bullhornSpec } from '../../../src/drivers/bullhorn/spec.ts';
import ceipal from '../../../src/drivers/ceipal/index.ts';
import { ceipalSpec } from '../../../src/drivers/ceipal/spec.ts';
import clearcompany from '../../../src/drivers/clearcompany/index.ts';
import { clearcompanySpec } from '../../../src/drivers/clearcompany/spec.ts';
import comeet from '../../../src/drivers/comeet/index.ts';
import { comeetSpec } from '../../../src/drivers/comeet/spec.ts';
import freshteam from '../../../src/drivers/freshteam/index.ts';
import { freshteamSpec } from '../../../src/drivers/freshteam/spec.ts';
import { accountMatchers, type KitDriver } from '../../../src/drivers/kit/define.ts';
import { specField, specMarker, specTarget, validateSpec, type AtsSpec } from '../../../src/drivers/kit/spec.ts';
import manatal from '../../../src/drivers/manatal/index.ts';
import { manatalSpec } from '../../../src/drivers/manatal/spec.ts';
import paycom from '../../../src/drivers/paycom/index.ts';
import { paycomSpec } from '../../../src/drivers/paycom/spec.ts';
import paycor from '../../../src/drivers/paycor/index.ts';
import { paycorSpec } from '../../../src/drivers/paycor/spec.ts';
import { loadDrivers } from '../../../src/drivers/registry.ts';
import zohorecruit from '../../../src/drivers/zohorecruit/index.ts';
import { zohorecruitSpec } from '../../../src/drivers/zohorecruit/spec.ts';
import { markers } from '../../../src/detect/markers/index.ts';
import { classifyButton } from '../../../src/engine/walker/buttons.ts';
import { isVerificationCodePattern } from '../../../src/email/reader.ts';
import { getJobHints } from '../../../src/metadata/index.ts';
import { parseAtsUrl } from '../../../src/resolve/ats-url.ts';
import { detectDestinationAts } from '../../../src/resolve/destination-ats.ts';
import { stripTracking } from '../../../src/resolve/tracking.ts';
import { stateSchema } from '../../../src/state/schema.ts';

const specs: AtsSpec[] = [zohorecruitSpec, manatalSpec, comeetSpec, freshteamSpec, paycomSpec, paycorSpec, clearcompanySpec, applicantproSpec, bullhornSpec, ceipalSpec];
const drivers = [zohorecruit, manatal, comeet, freshteam, paycom, paycor, clearcompany, applicantpro, bullhorn, ceipal] as KitDriver[];

const paycomKey = '715F4103F5E4D572C92AFE85684343DC';
const client = '8a7883c675e27bdc0175fbb3c1a9084d';
const job = '8a7883a888e0b74c018907abb1c87729';
const uuid = 'bce8bbee-d453-2d23-facf-9cb53a2f9538';
const paycorApply = `https://recruitingbypaycor.com/career/SubmitResume.action?clientId=${client}&id=${job}`;

describe('[R54] URL rules', () => {
  it.each([
    ['https://acme.zohorecruit.com/jobs/Careers/662807000012591151/Toolmaker-%E2%80%93-Machinist?source=CareerSite',
      { ats: 'zohorecruit', tenant: 'acme', boardToken: 'Careers', jobId: '662807000012591151',
        applyUrl: 'https://acme.zohorecruit.com/jobs/Careers/662807000012591151/Toolmaker-%E2%80%93-Machinist' }],
    ['https://acme-hr.zohorecruit.eu/jobs/Careers/662807000012591151/apply',
      { ats: 'zohorecruit', tenant: 'acme-hr', applyUrl: 'https://acme-hr.zohorecruit.eu/jobs/Careers/662807000012591151' }],
    ['https://acme.zohorecruit.com.au/jobs/Jobs/662807000012591151/Machinist/apply',
      { ats: 'zohorecruit', applyUrl: 'https://acme.zohorecruit.com.au/jobs/Jobs/662807000012591151/Machinist' }],
    ['https://www.careers-page.com/oldsagan/job/4R8X58YV',
      { ats: 'manatal', boardToken: 'oldsagan', jobId: '4R8X58YV', applyUrl: 'https://www.careers-page.com/oldsagan/job/4R8X58YV/apply' }],
    ['https://careers-page.com/acme-co/job/L3W76V98/apply/', { ats: 'manatal', applyUrl: 'https://www.careers-page.com/acme-co/job/L3W76V98/apply' }],
    ['https://www.comeet.com/jobs/zenity/19.000/senior-sales-engineer/7B.479-65.601',
      { ats: 'comeet', tenant: '19.000', boardToken: 'zenity', jobId: '7B.479-65.601',
        applyUrl: 'https://www.comeet.com/jobs/zenity/19.000/senior-sales-engineer/7B.479-65.601' }],
    ['https://fieldmaterials.freshteam.com/jobs/pkEPsllNKrO8/sales-development-representative-remote',
      { ats: 'freshteam', tenant: 'fieldmaterials', jobId: 'pkEPsllNKrO8',
        applyUrl: 'https://fieldmaterials.freshteam.com/jobs/pkEPsllNKrO8/sales-development-representative-remote' }],
    ['https://acme.freshteam.com/jobs/dUbPwPhQwJLw', { ats: 'freshteam', applyUrl: 'https://acme.freshteam.com/jobs/dUbPwPhQwJLw' }],
    [`https://www.paycomonline.net/v4/ats/web.php/portal/${paycomKey}/jobs/598660`,
      { ats: 'paycom', tenant: paycomKey, jobId: '598660', applyUrl: `https://www.paycomonline.net/v4/ats/web.php/portal/${paycomKey}/jobs/598660` }],
    [`https://phx.us-west.paycomonline.net/v4/ats/web.php/portal/${paycomKey.toLowerCase()}/jobs/12`, { ats: 'paycom', jobId: '12' }],
    [`https://recruitingbypaycor.com/career/JobIntroduction.action?clientId=${client}&id=${job}&source=&lang=en`,
      { ats: 'paycor', tenant: client, jobId: job, applyUrl: paycorApply }],
    [paycorApply, { ats: 'paycor', applyUrl: paycorApply }],
    [`https://hwh.clearcompany.com/careers/jobs/${uuid}/apply?source=CJB-0`,
      { ats: 'clearcompany', tenant: 'hwh', jobId: uuid, applyUrl: `https://hwh.clearcompany.com/careers/jobs/${uuid}/apply` }],
    [`https://hwh.clearcompany.com/careers/jobs/${uuid.toUpperCase()}`, { ats: 'clearcompany', jobId: uuid }],
    // The shared board's link to a posting, where <company>.hrmdirect.com now redirects.
    [`https://apply.clearcompany.com/hwh?jobId=${uuid}`,
      { ats: 'clearcompany', tenant: 'hwh', jobId: uuid, applyUrl: `https://hwh.clearcompany.com/careers/jobs/${uuid}/apply` }],
    ['https://storr.applicantpro.com/jobs/4226269',
      { ats: 'applicantpro', tenant: 'storr', jobId: '4226269', applyUrl: 'https://storr.applicantpro.com/jobs/4226269' }],
    ['https://storr.applicantpro.com/jobs/4226269.html', { ats: 'applicantpro', jobId: '4226269' }],
    ['https://www.applicantpro.com/openings/storr/jobs/4226269/NC-North-Carolina/Raleigh/Account-Executive',
      { ats: 'applicantpro', tenant: 'storr', applyUrl: 'https://storr.applicantpro.com/jobs/4226269' }],
  ])('%s', (url, target) => {
    expect(parseAtsUrl(url)).toMatchObject(target);
  });

  it.each([
    // Boards, other pages and near misses are not postings.
    'https://acme.zohorecruit.com/jobs/Careers',
    'https://acme.zohorecruit.com/jobs/Careers/abc/Machinist',
    'https://acme.zohorecruit.org/jobs/Careers/662807000012591151',
    'https://www.careers-page.com/oldsagan',
    'https://www.careers-page.com/oldsagan/job/4R8X58YV/refer',
    'https://evil.example/oldsagan/job/4R8X58YV',
    'https://www.comeet.com/jobs/zenity/19.000',
    'https://www.comeet.com/jobs/zenity/19.000/controller/D0F6C',
    'https://www.comeet.co/jobs/19.000/D0.F6C/apply',
    'https://fieldmaterials.freshteam.com/jobs',
    'https://fieldmaterials.freshteam.com/jobs/abc',
    `https://www.paycomonline.net/v4/ats/web.php/portal/${paycomKey}/career-page`,
    `https://www.paycomonline.net/v4/ats/web.php/portal/${paycomKey.slice(1)}/jobs/1`,
    `https://paycomonline.net.evil.example/v4/ats/web.php/portal/${paycomKey}/jobs/1`,
    `https://recruitingbypaycor.com/career/CareerHome.action?clientId=${client}`,
    `https://recruitingbypaycor.com/career/JobIntroduction.action?clientId=${client}&id=nope`,
    `https://recruitingbypaycor.com/career/Other.action?clientId=${client}&id=${job}`,
    // A board without its job, a company host's other page, a bad job id, a link elsewhere.
    'https://apply.clearcompany.com/hwh',
    `https://apply.clearcompany.com/hwh?jobId=${uuid.slice(1)}`,
    `https://hwh.clearcompany.com/hwh?jobId=${uuid}`,
    'https://hwh.clearcompany.com/careers/portal',
    'https://storr.applicantpro.com/jobs/',
    'https://storr.applicantpro.com/openings/storr/jobs/4226269',
    'https://www.applicantpro.com/jobs/4226269',
    'https://www.applicantpro.com/openings/www/jobs/4226269',
    'https://storr.applicantpro.com/account/login.php',
  ])('is not a posting: %s', (url) => {
    expect(parseAtsUrl(url)).toBeUndefined();
  });

  it('each driver matches its own postings only; Bullhorn and CEIPAL have no URL rule', () => {
    const urls: Record<string, string> = {
      zohorecruit: 'https://acme.zohorecruit.com/jobs/Careers/662807000012591151',
      manatal: 'https://www.careers-page.com/acme/job/4R8X58YV',
      comeet: 'https://www.comeet.com/jobs/acme/19.000/controller/D0.F6C',
      freshteam: 'https://acme.freshteam.com/jobs/pkEPsllNKrO8',
      paycom: `https://www.paycomonline.net/v4/ats/web.php/portal/${paycomKey}/jobs/1`,
      paycor: paycorApply,
      clearcompany: `https://acme.clearcompany.com/careers/jobs/${uuid}`,
      applicantpro: 'https://acme.applicantpro.com/jobs/4226269',
    };
    for (const driver of drivers) {
      for (const [ats, url] of Object.entries(urls)) expect(driver.matches(new URL(url))).toBe(ats === driver.ats);
    }
    expect((bullhornSpec as AtsSpec).urls).toBeUndefined();
    expect((ceipalSpec as AtsSpec).urls).toBeUndefined();
  });

  it('a rule that declines a URL names no posting', () => {
    expect(specTarget(clearcompanySpec, 'apply.clearcompany.com', '/hwh', new URLSearchParams())).toBeUndefined();
    expect(specTarget(clearcompanySpec, 'apply.clearcompany.com', '/hwh', new URLSearchParams({ jobId: uuid }))).toMatchObject({ jobId: uuid });
  });

  it('keeps the parameters that name a Paycor posting when stripping tracking ones', () => {
    expect(stripTracking(new URL(`${paycorApply}&utm_source=board&src=x#top`)).href).toBe(paycorApply);
  });

  it('recognises each portal\'s other pages, and boards such as hrmdirect.com', () => {
    const hosts: Record<string, string> = {
      zohorecruit: 'acme.zohorecruit.in', manatal: 'acme.careers-page.com', comeet: 'www.comeet.co', freshteam: 'acme.freshteam.com',
      paycom: 'www.paycomonline.com', paycor: 'recruitingbypaycor.com', clearcompany: 'acme.hrmdirect.com',
      applicantpro: 'www.applicantpro.com', bullhorn: 'cls5.bullhornstaffing.com', ceipal: 'jobsapi.ceipal.com',
    };
    for (const [ats, host] of Object.entries(hosts)) expect(detectDestinationAts(new URL(`https://${host}/`))).toBe(ats);
  });
});

describe('[R54] stored applications keep only what names the posting', () => {
  const state = (target: Record<string, unknown>) => stateSchema.shape.target.parse(target);

  it('keeps Paycor\'s clientId and id, built by its own URL rule', () => {
    expect(state({ ats: 'paycor', tenant: client, jobId: job, applyUrl: `${paycorApply}&lang=en#x` }).applyUrl).toBe(paycorApply);
    // Another posting's query is dropped.
    expect(state({ ats: 'paycor', jobId: '0'.repeat(32), applyUrl: paycorApply }).applyUrl)
      .toBe('https://recruitingbypaycor.com/career/SubmitResume.action');
  });

  it('accepts every pack ATS name', () => {
    for (const spec of specs) {
      expect(state({ ats: spec.ats, jobId: '1', applyUrl: 'https://example.com/jobs/1' }).ats).toBe(spec.ats);
    }
  });
});

describe('[R54] specs, markers and the field map', () => {
  it('every spec is valid, the one the registry loads and the one detection uses', async () => {
    const loaded = await loadDrivers();
    for (const spec of specs) {
      expect(validateSpec(spec).ok).toBe(true);
      expect((loaded.get(spec.ats as never) as KitDriver).spec).toBe(spec);
      expect(markers[spec.ats as keyof typeof markers]).toEqual(specMarker(spec));
    }
    expect(drivers.map((driver) => driver.ats)).toEqual(specs.map((spec) => spec.ats));
  });

  it('has no posting API: hints are unknown', async () => {
    for (const spec of specs) {
      expect(await getJobHints({ ats: spec.ats as never, jobId: '1', applyUrl: 'https://example.com/' })).toEqual({ open: 'unknown', expectedQuestions: [] });
    }
  });

  it('checks the kit\'s ready selectors: at least one when given', () => {
    expect(validateSpec({ ...zohorecruitSpec, ready: [] })).toEqual({ ok: false, errors: [expect.stringMatching(/^ready: /)] });
    expect(zohorecruitSpec.ready).toEqual(['#cw-submit-btn button']);
    expect(paycomSpec.ready).toEqual(['[data-testid$="-loadingbutton"]']);
  });

  it('maps untied labels and standard fields', () => {
    expect(specField(manatalSpec, { label: 'Full Name:' })).toBe('person.fullName');
    expect(specField(bullhornSpec, { label: 'Email *' })).toBe('contact.email');
    expect(specField(paycorSpec, { label: 'Mobile Phone' })).toBe('contact.phone');
    expect(zohorecruitSpec.fields.selectors['[data-zcqa="manual_Email"]']).toBe('contact.email');
    expect(freshteamSpec.fields.selectors['input[name="applicant[lead_attributes[mobile]]"]']).toBe('contact.phone');
    expect(clearcompanySpec.fields.selectors['input.email-confirm']).toBe('contact.email');
    expect(ceipalSpec.fields.selectors['#apply_without_registration #easy_mobile_number']).toBe('contact.phone');
    expect(paycorSpec.fields.selectors['input#firstName']).toBe('person.firstName');
    expect(comeetSpec.fields.selectors['#cv']).toBe('resume');
  });

  it('classifies each portal\'s own buttons: forward, final, never clicked', () => {
    expect(classifyButton('Continue', clearcompanySpec.buttons)).toBe('advance');
    expect(classifyButton('Next', paycomSpec.buttons)).toBe('advance');
    for (const spec of [zohorecruitSpec, freshteamSpec, paycomSpec, clearcompanySpec, applicantproSpec]) {
      expect(classifyButton('Submit Application', spec.buttons)).toBe('final');
    }
    expect(classifyButton('Submit application', comeetSpec.buttons)).toBe('final');
    expect(classifyButton('Apply', manatalSpec.buttons)).toBe('final');
    expect(classifyButton('Apply', ceipalSpec.buttons)).toBe('final');
    expect(classifyButton('Submit', paycorSpec.buttons)).toBe('final');
    expect(classifyButton('Send Application', bullhornSpec.buttons)).toBe('final');
  });

  it('refuses submit, sign-in, account creation and code sending (R15)', () => {
    for (const driver of drivers) expect(driver.dangerousActions).toContainEqual(expect.objectContaining({ class: 'submit' }));
    expect(clearcompany.dangerousActions).toContainEqual({ class: 'sign-in', selector: 'button.have-account-button' });
    expect(ceipal.dangerousActions).toContainEqual({ class: 'create-account', selector: '#apply_with_registration_btn' });
    expect(paycom.dangerousActions).toEqual(expect.arrayContaining([
      { class: 'sign-in', role: 'button', name: /^\s*sign in\s*$/i }, ...accountMatchers(paycomSpec.account),
    ]));
    expect(accountMatchers(paycomSpec.account).map(({ class: kind }) => kind)).toEqual(['create-account', 'create-account']);
    expect(accountMatchers(applicantproSpec.account).map(({ class: kind }) => kind)).toEqual(['create-account', 'create-account']);
    // A footer button that also reads Next is refused only once it sends.
    const footer = zohorecruit.dangerousActions.find(({ selector }) => selector === '#cw-submit-btn button')!;
    expect((footer.name as RegExp).test('Next')).toBe(false);
    expect((footer.name as RegExp).test('Submit Application')).toBe(true);
  });

  it('names verification senders and an anchored code pattern for the account-based ones (R21, R22)', () => {
    for (const driver of [paycom, applicantpro]) {
      expect(driver.verificationSenders.length).toBeGreaterThan(0);
      expect(isVerificationCodePattern(driver.verificationEmail!.codePattern)).toBe(true);
      expect(driver.verificationEmail!.codePattern.exec(`Your ${driver.spec.name} verification code is 123456.`)?.[1]).toBe('123456');
      expect(driver.accountWall).toBeTypeOf('function');
    }
    for (const driver of [zohorecruit, manatal, comeet, freshteam, paycor, clearcompany, bullhorn, ceipal]) {
      expect(driver.verificationSenders).toEqual([]);
      expect(driver.accountWall).toBeUndefined();
      expect(driver.submitApplication).toBeTypeOf('function');
    }
  });
});
