// [R49] SAP SuccessFactors: URL rules (hosted career sites, old jobreqcareer links), targets and how they are stored,
// markers, the field map, button classes, dangerous and account controls, and the per-company data privacy consent.
import { describe, expect, it } from 'vitest';
import { markers } from '../../../src/detect/markers/index.ts';
import { neverDraftCategory } from '../../../src/draft/guard.ts';
import { accountMatchers, finalMatchers, type KitDriver } from '../../../src/drivers/kit/define.ts';
import type { FieldInfo } from '../../../src/drivers/kit/page-scripts/fields.ts';
import { specField, specMarker, validateSpec } from '../../../src/drivers/kit/spec.ts';
import { loadDrivers } from '../../../src/drivers/registry.ts';
import successfactors from '../../../src/drivers/successfactors/index.ts';
import { consentKey, consentPlan, consentQuestion, savedConsent } from '../../../src/drivers/successfactors/consent.ts';
import { applyButtons, createButton, signInButton, successfactorsSpec } from '../../../src/drivers/successfactors/spec.ts';
import { classifyButton } from '../../../src/engine/walker/buttons.ts';
import { ProfileSchema } from '../../../src/profile/index.ts';
import { parseAtsUrl } from '../../../src/resolve/ats-url.ts';
import { stripTracking } from '../../../src/resolve/tracking.ts';
import { stateSchema } from '../../../src/state/schema.ts';
import { syntheticProfile } from '../profile/fixture.ts';

const hosted = (host: string, query: string) => `https://${host}/career?${query}`;

describe('[R49] SuccessFactors URL rules', () => {
  it.each([
    [hosted('career10.successfactors.com', 'company=C0001234567P&career_ns=job_listing&career_job_req_id=108309'),
      { ats: 'successfactors', tenant: 'C0001234567P', jobId: '108309',
        applyUrl: hosted('career10.successfactors.com', 'company=C0001234567P&career_ns=job_listing&career_job_req_id=108309') }],
    // Tracking and session parameters are dropped; the apply URL holds only the company and the requisition.
    [hosted('career5.successfactors.eu', 'career_job_req_id=21055&company=acmeP&rcm_site_locale=en_GB&_s.crb=abc%3D&utm_source=x'),
      { ats: 'successfactors', tenant: 'acmeP', jobId: '21055', applyUrl: hosted('career5.successfactors.eu', 'company=acmeP&career_ns=job_listing&career_job_req_id=21055') }],
    ['https://career41.sapsf.com/careers?company=acmetec&career_job_req_id=14179',
      { tenant: 'acmetec', jobId: '14179', applyUrl: hosted('career41.sapsf.com', 'company=acmetec&career_ns=job_listing&career_job_req_id=14179') }],
    // The older link names the requisition `jobId`.
    ['https://career4.successfactors.com/sfcareer/jobreqcareer?jobId=7788&company=acme-co&username=',
      { tenant: 'acme-co', jobId: '7788', applyUrl: hosted('career4.successfactors.com', 'company=acme-co&career_ns=job_listing&career_job_req_id=7788') }],
    ['https://career.sapsf.eu/career/?company=a_b&career_job_req_id=1', { tenant: 'a_b', jobId: '1' }],
  ])('%s', (url, target) => {
    expect(parseAtsUrl(url)).toMatchObject(target);
    expect(successfactors.matches(new URL(url))).toBe(true);
  });

  it.each([
    // A job list, a sign-in page, a company without a requisition: not postings.
    hosted('career8.successfactors.com', 'company=lan&career_ns=job_listing_summary'),
    hosted('career8.successfactors.com', 'company=lan&career_job_req_id=abc'),
    hosted('career8.successfactors.com', 'career_job_req_id=12'),
    hosted('career8.successfactors.com', 'company=bad%20id&career_job_req_id=12'),
    // SuccessFactors' other hosts and paths are not career sites.
    hosted('performancemanager4.successfactors.com', 'company=acme&career_job_req_id=1'),
    hosted('api10.sapsf.com', 'company=acme&career_job_req_id=1'),
    'https://career10.successfactors.com/portalcareer?company=acme&career_job_req_id=1',
    'https://career10.successfactors.org/career?company=acme&career_job_req_id=1',
    'https://career10.successfactors.com.evil.example/career?company=acme&career_job_req_id=1',
    // An RMK site on the employer's own domain names no SuccessFactors posting by URL: its page does (markers).
    'https://acmecareers.example/job/Manager-%28HRIS%29/14179-en_US/',
  ])('is not a posting: %s', (url) => {
    expect(parseAtsUrl(url)).toBeUndefined();
    expect(successfactors.matches(new URL(url))).toBe(false);
  });

  it('keeps the company and requisition when stripping tracking parameters', () => {
    const url = hosted('career10.successfactors.com', 'company=acmeP&career_job_req_id=1&utm_source=board#top');
    expect(stripTracking(new URL(url)).href).toBe(hosted('career10.successfactors.com', 'company=acmeP&career_job_req_id=1'));
  });

  it('stores the query its own URL rule builds, and only for this posting', () => {
    const state = (target: Record<string, unknown>) => stateSchema.shape.target.parse(target);
    const own = hosted('career10.successfactors.com', 'company=acmeP&career_ns=job_listing&career_job_req_id=1');
    expect(state({ ats: 'successfactors', tenant: 'acmeP', jobId: '1', applyUrl: `${own}&x=y` }).applyUrl).toBe(own);
    expect(state({ ats: 'successfactors', tenant: 'acmeP', jobId: '2', applyUrl: own }).applyUrl).toBe('https://career10.successfactors.com/career');
  });
});

describe('[R49] SuccessFactors spec, markers and field map', () => {
  it('is valid, is the one the registry loads, and is the detector\'s marker', async () => {
    expect(validateSpec(successfactorsSpec).ok).toBe(true);
    expect(((await loadDrivers()).get('successfactors') as KitDriver).spec).toBe(successfactorsSpec);
    expect(markers.successfactors).toEqual(specMarker(successfactorsSpec));
    expect(markers.successfactors.selectors).toEqual(expect.arrayContaining(['#careerform #career_company', '.jobDisplayShell a[href*="/talentcommunity/apply/"]']));
    expect(markers.successfactors.embed).toContain('iframe[src*=".sapsf.com/career"]');
  });

  it('maps the colon-ended labels SuccessFactors uses', () => {
    expect(specField(successfactorsSpec, { label: 'Retype Email Address:' })).toBe('contact.email');
    expect(specField(successfactorsSpec, { label: 'Country/Region of Residence:' })).toBe('address.country');
    expect(specField(successfactorsSpec, { label: 'Cell Phone:' })).toBe('contact.phone');
    expect(specField(successfactorsSpec, { label: 'First Name:' })).toBeUndefined();
  });

  it('classifies its buttons by the walker\'s own tables: Apply and Submit are final, Next goes forward', () => {
    expect(successfactorsSpec.buttons).not.toHaveProperty('final');
    expect(classifyButton('Apply')).toBe('final');
    expect(classifyButton('Submit')).toBe('final');
    expect(classifyButton('Next')).toBe('advance');
    expect(classifyButton('Save Draft')).toBe('other');
  });

  it('refuses the application\'s Apply, sign-in, account creation and code sending (R15)', () => {
    const { dangerousActions } = successfactors;
    expect(dangerousActions).toContainEqual({ class: 'submit', selector: 'button:not([id^="applyButton_"]), input[type="submit"]', name: /^\s*apply\s*$/i });
    expect(dangerousActions).toEqual(expect.arrayContaining(accountMatchers(successfactorsSpec.account)));
    expect(accountMatchers(successfactorsSpec.account).map(({ class: kind }) => kind)).toEqual(['create-account', 'sign-in', 'create-account']);
    expect(finalMatchers(successfactorsSpec)).toEqual([]);
    // The posting's Apply, sign-in and create-account buttons post the page's form: page steps for the guard.
    expect(successfactors.formNavigation).toEqual([...applyButtons, signInButton, createButton]);
    expect(successfactorsSpec.start).toEqual(applyButtons);
  });

  it('caps generated passwords at the site\'s 18 characters, accepts the statement in its dialog, and names senders', () => {
    expect(successfactorsSpec.account?.passwordLength).toBe(18);
    expect(successfactorsSpec.account?.consentAccept).toBe('[role="dialog"] button:text-is("Accept")');
    expect(successfactors.verificationSenders).toEqual(['no-reply@successfactors.example']);
    expect(successfactors.submitApplication).toBeTypeOf('function');
    expect(successfactors.accountWall).toBeTypeOf('function');
  });
});

describe('[R49] the data privacy statement: asked once per company', () => {
  const profile = (answers: Record<string, unknown>) => ProfileSchema.parse(syntheticProfile({ dummy: true, answers }));
  const box: FieldInfo = { index: 0, label: 'I have read and accept the data privacy statement', kind: 'checkbox', required: true };

  it('keys the answer by company, and asks it as a yes or no the model never drafts', () => {
    expect(consentKey('acmetec')).toBe('data privacy consent acmetec');
    const question = consentQuestion('acmetec');
    expect(question).toMatchObject({ key: 'data privacy consent acmetec', type: 'radio', options: ['Yes', 'No'], required: true });
    expect(question.label).toContain('acmetec');
    expect(neverDraftCategory({ question })).toBe('attestation');
  });

  it.each([
    [{ 'data privacy consent acmeP': 'Yes' }, 'yes'],
    [{ 'Data privacy consent: acmeP': true }, 'yes'],
    [{ 'data privacy consent acmeP': 'Accept' }, 'yes'],
    [{ 'data privacy consent acmeP': 'No' }, 'no'],
    [{ 'data privacy consent acmeP': false }, 'no'],
    [{ 'data privacy consent acmeP': 'maybe' }, undefined],
    [{ 'data privacy consent acmeP': ['Yes'] }, undefined],
    // Another company's answer is not this one's.
    [{ 'data privacy consent otherP': 'Yes' }, undefined],
    [{}, undefined],
  ] as const)('saved %j reads %s', (answers, consent) => {
    expect(savedConsent(profile(answers), 'acmeP')).toBe(consent);
  });

  it('plans a statement box: ticked on yes, left at review on no, asked otherwise; other fields are the kit\'s', () => {
    expect(consentPlan(box, 'acmeP', 'yes')).toEqual({ kind: 'fill', value: true });
    expect(consentPlan(box, 'acmeP', 'no')).toEqual({ kind: 'stop', reason: expect.stringContaining('declined acmeP') });
    expect(consentPlan(box, 'acmeP', undefined)).toEqual({ kind: 'ask', question: consentQuestion('acmeP') });
    expect(consentPlan({ ...box, label: 'Subscribe to job alerts' }, 'acmeP', 'yes')).toBeUndefined();
    expect(consentPlan({ ...box, kind: 'text' }, 'acmeP', 'yes')).toBeUndefined();
  });
});
