import { defineSpec } from '../kit/spec.ts';

export const workableSpec = defineSpec({
  ats: 'workable',
  name: 'Workable',
  urls: {
    hosts: ['apply.workable.com'],
    path: /^\/([\w-]+)\/j\/([a-zA-Z0-9]+)(?:\/apply)?$/,
    target: (host, [company, id]) => ({
      ats: 'workable', tenant: company!, boardToken: company!, jobId: id!,
      applyUrl: `https://${host}/${company!}/j/${id!}/apply/`,
    }),
  },
  markers: { selectors: ['form[data-ui="application-form"]:has([data-ui="firstname"])', '[data-ui="careers-page-content"] [data-ui="application-form-tab"]', '[data-ui="workable-account"]'] },
  dismiss: ['[data-ui="cookie-consent-decline"]'],
  fields: {
    selectors: { 'input[type="file"][data-ui="resume"]': 'resume', '#input_phone': 'contact.phone' },
    labels: {
      'First name': 'person.firstName', 'Last name': 'person.lastName',
      Email: 'contact.email', Phone: 'contact.phone', 'LinkedIn profile': 'links.linkedin',
    },
  },
  buttons: {
    advance: ['Next'],
    final: ['Submit application'],
    dangerous: [
      { class: 'submit', selector: '[data-ui="apply-button"]' },
      { class: 'sign-in', name: /^(sign in|apply with)/i },
      { class: 'send-verification', name: /(send|resend).*(code|verification)/i },
    ],
  },
  verificationSenders: ['no-reply@workable.example'],
  account: {
    markers: ['[data-ui="workable-account"]'],
    email: '#account-email', password: '#account-password',
    create: '[data-ui="create-account"]', code: '#verification-code', verify: '#verify-code',
  },
});
