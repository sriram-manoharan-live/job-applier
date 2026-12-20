import { defineSpec, type AtsSpec } from '../kit/spec.ts';

// Consent and signatures belong to the candidate even when mislabeled as name fields.
const common = {
  fields: { labels: { 'Given Name': 'person.firstName', 'Family Name': 'person.lastName' } },
  candidateOnly: {
    selectors: ['[id*="signature" i]', '[name*="signature" i]', '.apply-flow-esignature', '[name="honey-pot"]'],
    labels: /signature|attest|i agree|certify/i, always: true,
  },
  pages: { review: ['.apply-flow-review', '[id$="ReviewSubmission"]'] },
  buttons: {
    advance: ['Save and Continue'],
    final: ['Submit Application', 'Sign and Submit'],
    dangerous: [
      { class: 'submit', name: /^\s*(?:submit(?: application)?|sign|e-sign|accept and sign)\s*$/i },
      { class: 'send-verification', name: /(?:send|resend).*(?:pin|code)/i },
      { class: 'sign-up', selector: '[id*="StatementBeforeAuthentificationContent-ContinueButton"]' },
    ],
  },
} satisfies Partial<AtsSpec>;

const verification = {
  code: 'input[autocomplete="one-time-code"], input[name="verificationCode"]',
  verify: '#oracle-verify, button[name="verifyCode"]',
};

export const taleoSpec = defineSpec({
  ...common, ats: 'taleo', name: 'Oracle Taleo',
  urls: {
    hostPattern: /^[a-z0-9][a-z0-9-]{0,62}\.taleo\.net$/,
    path: /^\/careersection\/([\w-]{1,80})\/jobdetail\.ftl$/i,
    query: { job: /^[\w-]{1,80}$/ },
    target: (host, [section], params) => ({
      ats: 'taleo', tenant: host.split('.')[0]!, jobId: params.get('job')!,
      applyUrl: `https://${host}/careersection/${section}/jobdetail.ftl?job=${params.get('job')}`,
    }),
  },
  markers: { selectors: ['[id="requisitionDescriptionInterface.descRequisitionContainer"]', '[id="requisitionDescriptionInterface.descRequisition"]', '[id*="dialogTemplate-dialogForm-login"]'] },
  start: ['input[id^="requisitionDescriptionInterface.UP_APPLY_ON_REQ"]'],
  accountWall: ['[id*="StatementBeforeAuthentificationContent-ContinueButton"]'],
  account: {
    ...verification,
    markers: ['[id$="-userName"]', '[id$="-emailAddress"]'],
    email: '[id$="-userName"], [id$="-emailAddress"]',
    password: '[id$="-password"]', verifyPassword: '[id$="-confirmPassword"]',
    signIn: '[id$="-loginButton"]', toCreate: '[id$="-newUserButton"]',
    create: '#oracle-create, [id$="-registerButton"]',
  },
  verificationSenders: ['noreply@taleo.example'],
});

export const fusionSpec = defineSpec({
  ...common, ats: 'fusion', name: 'Oracle Recruiting Cloud',
  urls: {
    hostPattern: /^(?:[a-z0-9][a-z0-9-]{0,62}\.)+oraclecloud\.com$/,
    path: /^\/hcmUI\/CandidateExperience\/((?:[a-z]{2}(?:-[a-z]{2})?\/)?sites\/[\w-]{1,80})\/job\/([\w-]{1,60})(?:\/apply(?:\/email)?)?$/i,
    target: (host, [site, jobId]) => ({
      ats: 'fusion', tenant: host.split('.')[0]!, jobId: jobId!,
      applyUrl: `https://${host}/hcmUI/CandidateExperience/${site}/job/${jobId}/apply/email`,
    }),
  },
  markers: { selectors: ['.apply-flow', '.apply-flow-pagination__button', '.job-details__content', 'input[name="primary-email"]'] },
  dismiss: ['.cookie-consent__button.decline'],
  account: {
    ...verification,
    markers: ['input[name="primary-email"]'],
    email: 'input[name="primary-email"]',
    create: '#oracle-create, body:has(input[name="primary-email"]) .apply-flow-pagination__button.theme-color-1',
  },
  verificationSenders: ['noreply@fusion.example'],
});
