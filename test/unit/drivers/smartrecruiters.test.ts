// [R49] The SmartRecruiters spec: URL rules, markers, field plan for the privacy consent, button classes.
import { describe, expect, it } from 'vitest';
import smartrecruiters, { consentKey, consentPlan } from '../../../src/drivers/smartrecruiters/index.ts';
import { smartrecruitersSpec } from '../../../src/drivers/smartrecruiters/spec.ts';
import { validateSpec } from '../../../src/drivers/kit/spec.ts';
import type { FieldInfo } from '../../../src/drivers/kit/page-scripts/fields.ts';
import { markers } from '../../../src/detect/index.ts';
import { classifyButton } from '../../../src/engine/walker/buttons.ts';
import { parseProfile } from '../../../src/profile/index.ts';
import { parseAtsUrl } from '../../../src/resolve/ats-url.ts';
import { syntheticProfile } from '../profile/fixture.ts';

const profileWith = (answers: Record<string, string | boolean>) =>
  parseProfile(syntheticProfile({ dummy: true, answers }), '/tmp/profile.json');
const consent = (overrides: Partial<FieldInfo> = {}): FieldInfo => ({
  index: 0, kind: 'checkbox', required: true,
  label: 'I consent to the processing of my personal data as described in the Privacy Policy', ...overrides,
});

describe('[R49] the SmartRecruiters spec', () => {
  it('is valid and read by detection from one place', () => {
    expect(validateSpec(smartrecruitersSpec)).toMatchObject({ ok: true });
    expect(smartrecruiters.ats).toBe('smartrecruiters');
    expect(markers.smartrecruiters).toMatchObject({ name: 'SmartRecruiters', selectors: smartrecruitersSpec.markers.selectors });
    expect(markers.smartrecruiters.selectors).toContain('oc-oneclick-form');
    expect(smartrecruiters.verificationSenders).toEqual(smartrecruitersSpec.verificationSenders);
  });

  it.each([
    ['https://jobs.smartrecruiters.com/Acme-Corp/743999912345678-platform-engineer', 'Acme-Corp', '743999912345678'],
    ['https://jobs.smartrecruiters.com/Acme/743999912345678/', 'Acme', '743999912345678'],
    ['https://careers.smartrecruiters.com/Acme/743999912345678-platform-engineer', 'Acme', '743999912345678'],
    ['https://jobs.smartrecruiters.com/oneclick-ui/company/Acme/publication/0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b', 'Acme', '0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b'],
    ['https://jobs.smartrecruiters.com/ni/Acme/0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b', 'Acme', '0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b'],
  ])('reads a posting from %s', (url, boardToken, jobId) => {
    const path = new URL(url).pathname.replace(/\/$/, '');
    expect(parseAtsUrl(url)).toEqual({
      ats: 'smartrecruiters', boardToken, jobId, applyUrl: `https://${new URL(url).hostname}${path}`,
    });
    expect(smartrecruiters.matches(new URL(url))).toBe(true);
  });

  it.each([
    'https://jobs.smartrecruiters.com/Acme',
    'https://jobs.smartrecruiters.com/Acme/not-a-number',
    'https://jobs.smartrecruiters.com/Acme/12345',
    'https://jobs.smartrecruiters.com/oneclick-ui/company/Acme/publication/not-a-uuid',
    'https://api.smartrecruiters.com/v1/companies/Acme/postings/743999912345678',
    'https://www.smartrecruiters.com/Acme/743999912345678',
    'https://jobs.smartrecruiters.com.evil.example/Acme/743999912345678',
    'https://evil.example/Acme/743999912345678',
    'https://user:pass@jobs.smartrecruiters.com/Acme/743999912345678',
    'http://127.0.0.1/Acme/743999912345678',
  ])('does not read %s as a posting', (url) => {
    expect(parseAtsUrl(url)).toBeUndefined();
    expect(smartrecruiters.matches(new URL(url))).toBe(false);
  });

  it('never clicks submit, import, sign-in, account or code controls', () => {
    const classes = new Set(smartrecruiters.dangerousActions.map(({ class: kind }) => kind));
    expect(classes).toEqual(new Set(['submit', 'sign-in', 'create-account', 'send-verification']));
    const names = smartrecruiters.dangerousActions.flatMap(({ name }) => name instanceof RegExp ? [name] : []);
    const refused = (text: string) => names.some((name) => name.test(text));
    for (const text of ['Submit application', 'Send application', 'Import from LinkedIn', 'Sign in', 'Create account', 'Resend code']) {
      expect(refused(text), text).toBe(true);
    }
    for (const text of ['Next', 'Continue', "I'm interested", 'Back']) expect(refused(text), text).toBe(false);
    // The spec's own whole names go into the guard too.
    expect(smartrecruiters.dangerousActions).toContainEqual({ class: 'submit', name: /^\s*Submit\s*$/i });
  });

  it('classes its buttons: Next and Continue go forward, Submit application is final', () => {
    const rules = { advance: smartrecruitersSpec.buttons.advance, final: smartrecruitersSpec.buttons.final };
    expect(classifyButton('Next', rules)).toBe('advance');
    expect(classifyButton('Continue', rules)).toBe('advance');
    expect(classifyButton('Send application', rules)).toBe('final');
    expect(classifyButton('Submit application', rules)).toBe('final');
    expect(classifyButton('Back', rules)).toBe('back');
  });
});

describe('[R49] the privacy consent is the candidate\'s call, remembered per company', () => {
  it('keys the answer by company', () => {
    expect(consentKey('Acme-Corp')).toBe('smartrecruiters consent acme corp');
    expect(consentKey('Acme-Corp')).not.toBe(consentKey('Other'));
  });

  it('asks once when nothing is saved, with the page\'s own label', () => {
    const plan = consentPlan('Acme', profileWith({}))(consent());
    expect(plan).toEqual({
      kind: 'ask', question: { key: 'smartrecruiters consent acme', label: consent().label, type: 'checkbox', required: true },
    });
  });

  it.each([true, 'yes', 'True'])('ticks it once the candidate said %s for this company', (saved) => {
    const plan = consentPlan('Acme', profileWith({ [consentKey('Acme')]: saved }))(consent());
    expect(plan).toEqual({ kind: 'fill', value: true });
  });

  it('reads an older spelling of the saved key', () => {
    expect(consentPlan('Acme', profileWith({ smartrecruitersConsentAcme: true }))(consent())).toEqual({ kind: 'fill', value: true });
  });

  it('does not reuse one company\'s yes for another', () => {
    const plan = consentPlan('Other', profileWith({ [consentKey('Acme')]: true }))(consent());
    expect(plan).toMatchObject({ kind: 'ask', question: { key: 'smartrecruiters consent other' } });
  });

  it('leaves a declined required consent for the candidate, and an optional one blank', () => {
    const declined = profileWith({ [consentKey('Acme')]: false });
    expect(consentPlan('Acme', declined)(consent())).toEqual({ kind: 'stop', reason: 'privacy consent not given: tick it yourself' });
    expect(consentPlan('Acme', profileWith({}))(consent({ required: false }))).toEqual({ kind: 'blank', reason: 'privacy consent is your call' });
  });

  it('leaves every other field to the kit', () => {
    const plan = consentPlan('Acme', profileWith({}));
    expect(plan(consent({ label: 'First name', kind: 'text' }))).toBeUndefined();
    expect(plan(consent({ label: 'I am happy to relocate' }))).toBeUndefined();
    expect(plan(consent({ kind: 'text' }))).toBeUndefined();
  });
});
