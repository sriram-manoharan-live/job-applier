// Dayforce candidate portal as data (R49). Postings live at
// jobs.dayforcehcm.com/[<locale>/]<tenant>/<site>/jobs/<id>; the application is …/jobs/<id>/apply, which first
// asks how to apply: without an account (taken first), or signed in to a Dayforce candidate account (the
// Workday account rule, R20). Then Candidate Info, Questionnaire and Submit steps. Seen on a live posting,
// December 2026; the sign-in form's controls are unverified (Q3).
import { defineSpec } from '../kit/spec.ts';

export const dayforceSpec = defineSpec({
  ats: 'dayforce',
  name: 'Dayforce',
  urls: {
    hosts: ['jobs.dayforcehcm.com'],
    path: /^\/(?:([a-z]{2}-[a-z]{2})\/)?([\w-]{1,60})\/([\w-]{1,60})\/jobs\/(\d{1,12})(?:\/apply)?$/i,
    target: (host, [locale, tenant, site, jobId]) => ({
      ats: 'dayforce', tenant: tenant!, boardToken: site!, jobId: jobId!,
      applyUrl: `https://${host}/${locale ? `${locale}/` : ''}${tenant!}/${site!}/jobs/${jobId!}/apply`,
    }),
  },
  markers: {
    selectors: ['[test-id="flow-selection-page"]', '[test-id^="application-step-"]', '[test-id="job-details-header"]'],
  },
  // The email asked twice: both are the profile's email.
  fields: { labels: { 'Confirm Email Address': 'contact.email' } },
  // The cookie banner is refused; the preference center it can open is closed without saving: never accepted.
  dismiss: ['[test-id="cookie-preferences-banner-reject-button"]', '[test-id="close-button-cookie-details"]'],
  pages: { review: ['[test-id="application-step-submit"]'] },
  buttons: {
    final: ['Submit Application'],
    dangerous: [
      { class: 'submit', selector: '[test-id="application-submit"]' },
      { class: 'submit', role: 'button', name: /^\s*submit(?: application)?\s*$/i },
      { class: 'send-verification', name: /(send|resend).*(code|verification)/i },
    ],
  },
  // E-signature and attestation fields are the candidate's (R49).
  candidateOnly: { selectors: ['[test-id*="signature" i]', '[test-id*="attestation" i]'], always: true },
  account: {
    markers: ['[test-id="flow-selection-page"]', '[test-id="candidate-sign-in-form"]', '[test-id="candidate-create-account-form"]'],
    guest: '[test-id="apply-without-account"]',
    toCreate: '[test-id="logged-out-content-create-account"]',
    email: '[test-id="candidate-sign-in-form"] input[type="email"], [test-id="candidate-create-account-form"] input[type="email"]',
    password: '[test-id="candidate-sign-in-form"] input[type="password"], [test-id="candidate-create-account-form"] input[name="password"]',
    verifyPassword: '[test-id="candidate-create-account-form"] input[name="confirmPassword"]',
    fields: {
      '[test-id="candidate-create-account-form"] input[name="firstName"]': 'person.firstName',
      '[test-id="candidate-create-account-form"] input[name="lastName"]': 'person.lastName',
    },
    signIn: '[test-id="candidate-sign-in-submit"]',
    create: '[test-id="candidate-create-account-submit"]',
    code: '[test-id="verification-code-input"] input, input[autocomplete="one-time-code"]',
    verify: '[test-id="verification-code-submit"]',
  },
  /** Synthetic placeholders: the real senders are seeded per scope Q6. */
  verificationSenders: ['no-reply@dayforce.example'],
});
