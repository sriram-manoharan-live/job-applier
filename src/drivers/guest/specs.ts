import { defineSpec, type AtsSpec } from '../kit/spec.ts';
import type { DetectableAts } from '../../types.ts';

/** Guest flows only. Stop at an unexpected account wall. */
export function guestSpec(ats: DetectableAts, name: string, urls: NonNullable<AtsSpec['urls']>, form: string, submitSelector: string, opener?: string) {
  const selectors = opener ? [form, opener] : [form];
  return defineSpec({
    ats, name, urls, submitSelector,
    markers: { selectors },
    fields: { labels: {
      'First name': 'person.firstName', 'Last name': 'person.lastName', 'Full name': 'person.fullName',
      'First name required': 'person.firstName', 'Last name required': 'person.lastName',
      'Email required': 'contact.email', 'Phone required': 'contact.phone',
      Email: 'contact.email', 'Email address': 'contact.email', Phone: 'contact.phone',
      'Phone number': 'contact.phone', 'LinkedIn profile': 'links.linkedin',
    } },
    candidateOnly: {
      selectors: ['[name*="signature" i]', '[name*="consent" i]', '[name*="gdpr" i]'],
      labels: /\b(signature|consent|privacy|i agree|i accept|i certify|terms and conditions)\b/i,
    },
    pages: { review: ['[data-review-summary]'] },
    buttons: {
      final: ['Submit application', 'Send application', 'Submit my application'],
      dangerous: [
        { class: 'submit', selector: submitSelector },
        { class: 'create-account', name: /^create account$/i },
        { class: 'send-verification', name: /^send (verification )?code$/i },
      ],
    },
    verificationSenders: ['no-reply@' + ats + '.example'],
    accountWall: ['[data-login-wall]', 'form input[type=password]'],
  });
}

export const recruitee = guestSpec('recruitee', 'Recruitee', {
  hostPattern: /^[a-z0-9-]+\.recruitee\.com$/,
  path: /^\/o\/([\w-]+)(?:\/c\/new)?$/,
  target: (host, [slug]) => ({
    ats: 'recruitee', boardToken: host.split('.')[0]!, jobId: host + '/' + slug!,
    applyUrl: 'https://' + host + '/o/' + slug! + '/c/new',
  }),
}, 'form#offer-application-form', 'form#offer-application-form [data-testid="submit-application-form-button"]');

export const teamtailor = guestSpec('teamtailor', 'Teamtailor', {
  hostPattern: /^[a-z0-9-]+\.teamtailor\.com$/,
  path: /^\/jobs\/((\d+)(?:-[\w-]+)?)(?:\/applications\/new)?$/,
  target: (host, [slug, id]) => ({
    ats: 'teamtailor', boardToken: host, jobId: id!,
    applyUrl: 'https://' + host + '/jobs/' + slug! + '/applications/new',
  }),
}, 'form#job-application-form[data-controller~="careersite--form"]', '#job-application-form input[type=submit][name=commit]');

// Require both Rippling attribution and a candidate form. A challenge, newsletter
// or a link to a Rippling posting alone must never enable submission.
const ripplingForm = 'body:has(footer a[href^="https://www.rippling.com/"]) form:has(input[type=email]):has(input[type=file])';
export const rippling = guestSpec('rippling', 'Rippling', {
  hosts: ['ats.rippling.com'],
  path: /^\/((?:[a-z]{2}-[A-Z]{2}\/)?)([\w-]+)\/jobs\/([\w-]+)(?:\/apply)?$/,
  target: (host, [locale, company, id]) => ({
    ats: 'rippling', boardToken: company!, jobId: id!,
    applyUrl: 'https://' + host + '/' + locale! + company! + '/jobs/' + id! + '/apply',
  }),
}, ripplingForm, ripplingForm + ' button[type=submit]');

export const bamboohr = guestSpec('bamboohr', 'BambooHR', {
  hostPattern: /^[a-z0-9-]+\.bamboohr\.com$/,
  path: /^\/careers\/(\d+)$/,
  target: (host, [id]) => ({
    ats: 'bamboohr', boardToken: host.split('.')[0]!, jobId: host + '/' + id!,
    applyUrl: 'https://' + host + '/careers/' + id!,
  }),
}, 'form#job-application-form:has(#firstName)', 'button[type=submit][form="job-application-form"]',
'button[type=button][data-bi-id="careers-site-apply-button"]');

export const guestSpecs = [bamboohr, rippling, recruitee, teamtailor];
