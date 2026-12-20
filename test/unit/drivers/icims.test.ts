// [R49] The iCIMS driver's rules: URL rules and targets, the resolver and detector reading them, the
// markers, the field map, button classes, dangerous controls and the candidate-only fields.
import { describe, expect, it } from 'vitest';
import { icims as icimsMarker } from '../../../src/detect/markers/icims.ts';
import { markers } from '../../../src/detect/markers/index.ts';
import driver, { createIcimsDriver, submitControl } from '../../../src/drivers/icims/index.ts';
import { icimsHost, icimsSpec, icimsTarget, pageSteps } from '../../../src/drivers/icims/spec.ts';
import { specField, validateSpec } from '../../../src/drivers/kit/spec.ts';
import { classifyButton } from '../../../src/engine/walker/buttons.ts';
import { parseAtsUrl } from '../../../src/resolve/ats-url.ts';

describe('[R49] iCIMS URL rules', () => {
  it.each([
    ['https://careers-acme.icims.com/jobs/1001/robotics-technician/job', 'careers-acme', '1001', 'https://careers-acme.icims.com/jobs/1001/robotics-technician/job?mode=apply&apply=yes'],
    ['https://careers-acme.icims.com/jobs/1001/robotics-technician/job?in_iframe=1&mode=job', 'careers-acme', '1001', 'https://careers-acme.icims.com/jobs/1001/robotics-technician/job?mode=apply&apply=yes'],
    ['https://uscareers-acme.icims.com/jobs/22/job/', 'uscareers-acme', '22', 'https://uscareers-acme.icims.com/jobs/22/job?mode=apply&apply=yes'],
    ['https://jobs-acme.icims.com/jobs/7/sr-solution-architect---remote-ga/login', 'jobs-acme', '7', 'https://jobs-acme.icims.com/jobs/7/sr-solution-architect---remote-ga/job?mode=apply&apply=yes'],
    ['https://acme.icims.com/jobs/9/servicenow-developer-%26-cmdb/candidate', 'acme', '9', 'https://acme.icims.com/jobs/9/servicenow-developer-%26-cmdb/job?mode=apply&apply=yes'],
    ['http://careers-acme.icims.com/jobs/5/x/apply', 'careers-acme', '5', 'https://careers-acme.icims.com/jobs/5/x/job?mode=apply&apply=yes'],
  ])('%s is a posting', (url, tenant, jobId, applyUrl) => {
    expect(parseAtsUrl(url)).toEqual({ ats: 'icims', tenant, jobId, applyUrl });
    expect(driver.matches(new URL(url))).toBe(true);
  });

  it.each([
    'https://www.icims.com/jobs/1001/job',
    'https://api.icims.com/jobs/1001/x/job',
    'https://careers-acme.icims.com/jobs/search?ss=1',
    'https://careers-acme.icims.com/jobs/intro',
    'https://careers-acme.icims.com/jobs/abc/x/job',
    'https://careers-acme.icims.com/jobs/1001/x/referral',
    'https://careers-acme.icims.com.evil.example/jobs/1001/x/job',
    'https://evil-icims.com/jobs/1001/x/job',
    'https://a.b.icims.com/jobs/1001/x/job',
    'https://careers-acme.icims.com:8443/jobs/1001/x/job',
  ])('%s is not', (url) => {
    expect(parseAtsUrl(url)).toBeUndefined();
    expect(driver.matches(new URL(url))).toBe(false);
  });

  it('names the tenant by its host label, and builds the apply route without a slug', () => {
    expect(icimsHost.test('-acme.icims.com')).toBe(false);
    expect(icimsTarget('careers-acme.icims.com', '3')).toEqual({
      ats: 'icims', tenant: 'careers-acme', jobId: '3', applyUrl: 'https://careers-acme.icims.com/jobs/3/job?mode=apply&apply=yes',
    });
    expect(icimsTarget('portal.example', '3').tenant).toBe('portal.example');
  });
});

describe('[R49] iCIMS spec', () => {
  it('validates, and feeds the detector its markers and embed slots', () => {
    expect(validateSpec(icimsSpec).ok).toBe(true);
    expect(markers.icims).toBe(icimsMarker);
    expect(icimsMarker).toEqual({
      name: 'iCIMS', selectors: ['.iCIMS_MainWrapper', 'form#enterEmailForm'],
      embed: ['iframe#icims_content_iframe', 'iframe[src*=".icims.com/jobs/"]'],
    });
  });

  it('maps the portal\'s address labels to profile paths', () => {
    expect(specField(icimsSpec, { label: 'Zip/Postal Code' })).toBe('address.postalCode');
    expect(specField(icimsSpec, { label: 'state / province' })).toBe('address.state');
    expect(specField(icimsSpec, { label: 'Desired Salary' })).toBeUndefined();
  });

  it.each([
    ['Next', 'advance'], ['Save and Continue', 'advance'], ['Submit Application', 'final'], ['Submit', 'final'],
    ['Apply for this job online', 'final'], ['Back', 'back'], ['Log In', 'other'],
  ] as const)('the button "%s" is %s', (name, kind) => {
    expect(classifyButton(name, icimsSpec.buttons)).toBe(kind);
  });

  it('refuses submit, sign-in, account and code controls, and lists only its own page steps', () => {
    const classes = Object.fromEntries(driver.dangerousActions.filter((matcher) => matcher.selector).map((matcher) => [matcher.selector, matcher.class]));
    expect(classes).toMatchObject({
      [submitControl]: 'submit', '#enterEmailSubmitButton': 'sign-in', '#loginSubmitButton': 'sign-in',
      '#createAccountSubmitButton': 'create-account', '#verifyCodeButton': 'create-account',
    });
    // Every final name is a guard matcher too.
    expect(driver.dangerousActions.filter((matcher) => matcher.class === 'submit' && matcher.name instanceof RegExp)
      .some((matcher) => (matcher.name as RegExp).test('Submit Application'))).toBe(true);
    expect(driver.dangerousActions.some((matcher) => matcher.class === 'send-verification' && (matcher.name as RegExp).test('Resend code'))).toBe(true);
    expect(driver.formNavigation).toEqual(pageSteps);
    expect(pageSteps).not.toContain(submitControl);
    expect(driver.verificationSenders.every((sender) => sender.endsWith('.example'))).toBe(true);
    expect(createIcimsDriver().ats).toBe('icims');
  });

  it.each([
    'Electronic Signature (type your full name)', 'E-Signature', 'I agree', 'I certify that the information I gave is true', 'I consent to texts',
  ])('"%s" is the candidate\'s alone', (label) => {
    expect(icimsSpec.candidateOnly.labels.test(label)).toBe(true);
  });

  it.each(['First Name', 'Desired Salary', 'Signing bonus expected?'])('"%s" is not', (label) => {
    expect(icimsSpec.candidateOnly.labels.test(label)).toBe(false);
  });
});
