// [R49] The payroll-suite pack (UKG, ADP, Paylocity, Dayforce): URL rules, targets, markers, field maps,
// button classes, dangerous and account controls, verification senders, and how their URLs are kept.
import { describe, expect, it } from 'vitest';
import adp from '../../../src/drivers/adp/index.ts';
import { adpSpec } from '../../../src/drivers/adp/spec.ts';
import dayforce from '../../../src/drivers/dayforce/index.ts';
import { dayforceSpec } from '../../../src/drivers/dayforce/spec.ts';
import { accountMatchers, type KitDriver } from '../../../src/drivers/kit/define.ts';
import { specField, specMarker, validateSpec } from '../../../src/drivers/kit/spec.ts';
import paylocity from '../../../src/drivers/paylocity/index.ts';
import { paylocitySpec } from '../../../src/drivers/paylocity/spec.ts';
import { loadDrivers } from '../../../src/drivers/registry.ts';
import ukg from '../../../src/drivers/ukg/index.ts';
import { ukgSpec } from '../../../src/drivers/ukg/spec.ts';
import { markers } from '../../../src/detect/markers/index.ts';
import { classifyButton } from '../../../src/engine/walker/buttons.ts';
import { isVerificationCodePattern } from '../../../src/email/reader.ts';
import { parseAtsUrl } from '../../../src/resolve/ats-url.ts';
import { stripTracking } from '../../../src/resolve/tracking.ts';
import { stateSchema } from '../../../src/state/schema.ts';

const opp = '3155ab86-5b7e-4df6-bc90-c45cb5bc65c0';
const board = '73d20f56-33cd-4859-a6e3-7c858a9a8241';
const cid = '7c54674a-7328-40a5-a696-f05ff3f87489';
const adpPath = 'https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html';

describe('[R49] URL rules', () => {
  it.each([
    [`https://recruiting2.ultipro.com/HEL1006HELI/JobBoard/${board}/OpportunityDetail?opportunityId=${opp}`,
      { ats: 'ukg', tenant: 'HEL1006HELI', boardToken: board, jobId: opp,
        applyUrl: `https://recruiting2.ultipro.com/HEL1006HELI/JobBoard/${board}/OpportunityApply?opportunityId=${opp}` }],
    [`https://recruiting.ultipro.com/MUS1002MOMA/JobBoard/${board}/OpportunityApply/?opportunityId=${opp}&utm_source=x`,
      { ats: 'ukg', tenant: 'MUS1002MOMA', jobId: opp, applyUrl: `https://recruiting.ultipro.com/MUS1002MOMA/JobBoard/${board}/OpportunityApply?opportunityId=${opp}` }],
    [`${adpPath}?cid=${cid}&ccId=9200399011155_2&jobId=9201150089656_1&lang=en_US&source=CC2`,
      { ats: 'adp', tenant: cid, jobId: '9201150089656_1', applyUrl: `${adpPath}?cid=${cid}&jobId=9201150089656_1&ccId=9200399011155_2&lang=en_US` }],
    [`${adpPath}?jobId=12345&cid=${cid}`, { ats: 'adp', tenant: cid, jobId: '12345', applyUrl: `${adpPath}?cid=${cid}&jobId=12345` }],
    // A ccId or lang of the wrong shape is dropped, not trusted.
    [`${adpPath}?cid=${cid}&jobId=12345&ccId=a%20b&lang=english`, { ats: 'adp', jobId: '12345', applyUrl: `${adpPath}?cid=${cid}&jobId=12345` }],
    ['https://recruiting.paylocity.com/Recruiting/Jobs/Details/4732101',
      { ats: 'paylocity', jobId: '4732101', applyUrl: 'https://recruiting.paylocity.com/Recruiting/Jobs/Apply/4732101' }],
    ['https://recruiting.paylocity.com/recruiting/jobs/apply/4732101/', { ats: 'paylocity', jobId: '4732101' }],
    ['https://jobs.dayforcehcm.com/en-US/builders/CANDIDATEPORTAL/jobs/239470',
      { ats: 'dayforce', tenant: 'builders', boardToken: 'CANDIDATEPORTAL', jobId: '239470',
        applyUrl: 'https://jobs.dayforcehcm.com/en-US/builders/CANDIDATEPORTAL/jobs/239470/apply' }],
    ['https://jobs.dayforcehcm.com/herffjones/HERFFJONESCANDIDATEPORTAL/jobs/12/apply?flowSelection=true',
      { ats: 'dayforce', tenant: 'herffjones', applyUrl: 'https://jobs.dayforcehcm.com/herffjones/HERFFJONESCANDIDATEPORTAL/jobs/12/apply' }],
  ])('%s', (url, target) => {
    expect(parseAtsUrl(url)).toMatchObject(target);
  });

  it.each([
    // A board is not a posting.
    `https://recruiting2.ultipro.com/HEL1006HELI/JobBoard/${board}`,
    `https://recruiting2.ultipro.com/HEL1006HELI/JobBoard/${board}/OpportunityDetail`,
    `https://recruiting2.ultipro.com/HEL1006HELI/JobBoard/${board}/OpportunityDetail?opportunityId=not-a-guid`,
    `https://recruiting2.ultipro.com/HEL1006HELI/JobBoard/${board}/OpportunityDetail?opportunityId=${opp}x`,
    `https://signin-us.ultipro.com/HEL1006HELI/JobBoard/${board}/OpportunityDetail?opportunityId=${opp}`,
    `${adpPath}?cid=${cid}`,
    `${adpPath}?cid=${cid}&jobId=12;34`,
    `${adpPath}?cid=nope&jobId=1`,
    `https://workforcenow.adp.com/other.html?cid=${cid}&jobId=1`,
    'https://recruiting.paylocity.com/recruiting/jobs/All/6197b9db-7396-41d1-9bab-a64d738c1d73/Careers',
    'https://recruiting.paylocity.com/Recruiting/Jobs/JobNotFound',
    'https://2000recruiting.paylocity.com/Recruiting/Jobs/Details/33854',
    'https://jobs.dayforcehcm.com/en-US/builders/CANDIDATEPORTAL',
    'https://jobs.dayforcehcm.com/en-US/builders/CANDIDATEPORTAL/jobs/abc',
  ])('is not a posting: %s', (url) => {
    expect(parseAtsUrl(url)).toBeUndefined();
  });

  it('each driver matches its own postings only', () => {
    const urls = {
      ukg: `https://recruiting.ultipro.com/ACM1000ACME/JobBoard/${board}/OpportunityApply?opportunityId=${opp}`,
      adp: `${adpPath}?cid=${cid}&jobId=1`,
      paylocity: 'https://recruiting.paylocity.com/Recruiting/Jobs/Apply/1',
      dayforce: 'https://jobs.dayforcehcm.com/acme/Careers/jobs/1',
    };
    for (const driver of [ukg, adp, paylocity, dayforce]) {
      for (const [ats, url] of Object.entries(urls)) expect(driver.matches(new URL(url))).toBe(ats === driver.ats);
    }
  });

  it('keeps the parameters that name a posting when stripping tracking ones', () => {
    // `cid` is a tracking parameter elsewhere; on ADP it is the employer.
    expect(stripTracking(new URL(`${adpPath}?cid=${cid}&jobId=1&utm_source=board#top`)).href).toBe(`${adpPath}?cid=${cid}&jobId=1`);
    expect(stripTracking(new URL('https://example.com/jobs?cid=1&id=2')).href).toBe('https://example.com/jobs?id=2');
  });
});

describe('[R49] stored applications keep the query that names the posting', () => {
  const state = (target: Record<string, unknown>) => stateSchema.shape.target.parse(target);

  it('keeps UKG\'s opportunityId and ADP\'s cid and jobId, built by their own URL rule', () => {
    const ukgUrl = `https://recruiting.ultipro.com/ACM1000ACME/JobBoard/${board}/OpportunityApply?opportunityId=${opp}&utm_source=x`;
    expect(state({ ats: 'ukg', jobId: opp, applyUrl: ukgUrl }).applyUrl)
      .toBe(`https://recruiting.ultipro.com/ACM1000ACME/JobBoard/${board}/OpportunityApply?opportunityId=${opp}`);
    expect(state({ ats: 'adp', jobId: '1', applyUrl: `${adpPath}?jobId=1&cid=${cid}&x=y#frag` }).applyUrl).toBe(`${adpPath}?cid=${cid}&jobId=1`);
  });

  it('drops a query that names another posting or another ATS', () => {
    expect(state({ ats: 'adp', jobId: '2', applyUrl: `${adpPath}?cid=${cid}&jobId=1` }).applyUrl).toBe(adpPath);
    expect(state({ ats: 'paylocity', jobId: '1', applyUrl: `${adpPath}?cid=${cid}&jobId=1` }).applyUrl).toBe(adpPath);
    expect(state({ ats: 'paylocity', jobId: '1', applyUrl: 'https://recruiting.paylocity.com/Recruiting/Jobs/Apply/1?ref=x' }).applyUrl)
      .toBe('https://recruiting.paylocity.com/Recruiting/Jobs/Apply/1');
  });
});

describe('[R49] specs, markers and the field map', () => {
  const drivers = [ukg, adp, paylocity, dayforce] as KitDriver[];

  it('every spec is valid and is the one the registry loads', async () => {
    const loaded = await loadDrivers();
    for (const spec of [ukgSpec, adpSpec, paylocitySpec, dayforceSpec]) {
      expect(validateSpec(spec).ok).toBe(true);
      expect((loaded.get(spec.ats as never) as KitDriver).spec).toBe(spec);
      expect(markers[spec.ats as keyof typeof markers]).toEqual(specMarker(spec));
    }
    expect(drivers.map((driver) => driver.ats)).toEqual(['ukg', 'adp', 'paylocity', 'dayforce']);
  });

  it('maps Paylocity fields by automation id, and Dayforce\'s repeated email by label', () => {
    expect(specField(paylocitySpec, { label: '', automationId: 'infoFirstName' })).toBe('person.firstName');
    expect(specField(paylocitySpec, { automationId: 'public-site-address-us-state-input-base' })).toBe('address.state');
    expect(paylocitySpec.fields.selectors['#btn-forceResume']).toBe('resume');
    expect(specField(dayforceSpec, { label: 'Confirm  email address' })).toBe('contact.email');
    expect(specField(dayforceSpec, { label: 'Email Address' })).toBeUndefined();
  });

  it('classifies each portal\'s own buttons: forward, final, never clicked', () => {
    expect(classifyButton('Next Step', paylocitySpec.buttons)).toBe('advance');
    for (const spec of [ukgSpec, adpSpec, paylocitySpec, dayforceSpec]) expect(classifyButton('Submit Application', spec.buttons)).toBe('final');
    // ADP's Apply on the job description is final by its word: the spec opens it as a start control instead.
    expect(classifyButton('Apply', adpSpec.buttons)).toBe('final');
    expect(adpSpec.start).toContain('#recruitment_jobDescription_apply');
  });

  it('refuses submit, sign-in, account creation and code sending (R15)', () => {
    for (const driver of drivers) {
      expect(driver.dangerousActions).toContainEqual(expect.objectContaining({ class: 'submit' }));
      expect(driver.dangerousActions).toContainEqual({ class: 'submit', name: /^\s*Submit Application\s*$/i });
    }
    expect(ukg.dangerousActions).toEqual(expect.arrayContaining(accountMatchers(ukgSpec.account)));
    expect(accountMatchers(ukgSpec.account).map(({ class: kind }) => kind)).toEqual(['create-account', 'sign-in', 'create-account']);
    expect(accountMatchers(adpSpec.account).map(({ class: kind }) => kind)).toEqual(['create-account', 'create-account']);
    expect(accountMatchers(undefined)).toEqual([]);
    // A password account with no code step has nothing to verify.
    expect(accountMatchers({ ...ukgSpec.account, code: undefined, verify: undefined }).map(({ class: kind }) => kind)).toEqual(['create-account', 'sign-in']);
    expect(paylocity.dangerousActions).toContainEqual({ class: 'submit', selector: '[data-automation-id="btnNext"]', name: /\bsubmit\b/i });
    expect(adp.dangerousActions).toContainEqual({ class: 'sign-in', selector: '[id^="recruitment_login_signInWith"]' });
  });

  it('names its verification senders and an anchored code pattern (R21, R22)', () => {
    for (const driver of [ukg, adp, dayforce]) {
      expect(driver.verificationSenders.length).toBeGreaterThan(0);
      expect(isVerificationCodePattern(driver.verificationEmail!.codePattern)).toBe(true);
      expect(driver.verificationEmail!.codePattern.exec(`Your ${driver.ats === 'ukg' ? 'UKG' : driver.ats === 'adp' ? 'ADP' : 'Dayforce'} verification code is 123456.`)?.[1]).toBe('123456');
      expect(driver.submitApplication).toBeTypeOf('function');
      expect(driver.accountWall).toBeTypeOf('function');
    }
    // Paylocity has no candidate account, so nothing to verify.
    expect(paylocity.verificationSenders).toEqual([]);
    expect(paylocity.accountWall).toBeUndefined();
  });
});
