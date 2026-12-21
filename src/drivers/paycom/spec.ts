// Paycom's applicant tracking as data (R54). Postings live at
// [www.|<region>.]paycomonline.net/v4/ats/web.php/portal/<client key>/jobs/<id>; Apply opens "Save your application":
// legal names, email twice, phone, a text-message opt-in and a privacy box, and Continue To Application creates the
// candidate's account (no password, so a mailed code confirms it; an invisible hCaptcha guards it). So Paycom is account-based: the Workday rule
// applies (R20). Seen on a live posting, December 2026; the application past the account is from that page's own
// form components (the live run never creates an account).
import { defineSpec } from '../kit/spec.ts';

export const paycomSpec = defineSpec({
  ats: 'paycom',
  name: 'Paycom',
  urls: {
    hostPattern: /^(?:www\.|[a-z0-9-]+\.[a-z0-9-]+\.)?paycomonline\.net$/,
    path: /^\/v4\/ats\/web\.php\/portal\/([0-9A-F]{32})\/jobs\/(\d{1,12})$/i,
    target: (host, [clientKey, jobId]) => ({
      ats: 'paycom', tenant: clientKey!, jobId: jobId!,
      applyUrl: `https://${host}/v4/ats/web.php/portal/${clientKey!}/jobs/${jobId!}`,
    }),
  },
  // Paycom's portal shell (its configuration block and career-portal stylesheet, there as soon as the page loads; the
  // posting itself renders seconds later), and its own test ids on the posting's Apply and the account dialog's Continue.
  markers: {
    selectors: [
      '#Portal_configurations', 'link[href*="paycomonline.net/career-portal/"]',
      '[data-testid="Apply-loadingbutton"]', '[data-testid="createAccountNextButton-loadingbutton"]',
    ],
  },
  start: ['[data-testid="Apply-loadingbutton"]'],
  // Its buttons all carry a `-loadingbutton` test id: one shows once a page of the application has rendered.
  ready: ['[data-testid$="-loadingbutton"]'],
  buttons: {
    advance: ['Next', 'Continue'],
    final: ['Submit Application', 'Submit'],
    dangerous: [
      { class: 'submit', role: 'button', name: /^\s*submit(?: application)?\s*$/i },
      // The top bar's own Sign In and Create Account.
      { class: 'sign-in', role: 'button', name: /^\s*sign in\s*$/i },
      { class: 'create-account', role: 'button', name: /^\s*create account\s*$/i },
    ],
  },
  // Text-message opt-ins, attestations and signatures are the candidate's (R54).
  candidateOnly: { selectors: ['[name="candidate-primary-phone-message-opt-in-field"]'], labels: /\b(signature|attest|certify|consent)\b/i },
  account: {
    markers: ['[data-testid="createAccountNextButton-loadingbutton"]'],
    email: 'input#email',
    fields: {
      'input#firstName': 'person.firstName',
      'input#lastName': 'person.lastName',
      'input#confirmEmail': 'contact.email',
      'input#candidate-primary-phone-field': 'contact.phone',
    },
    consent: '#CheckboxOuterID-confirmPrivacyPolicy',
    create: '[data-testid="createAccountNextButton-loadingbutton"]',
    // A password-less account is confirmed by a mailed code. Paycom's code screen was not seen (the live run stops
    // before Continue): these name it by the code input's standard autocomplete and Paycom's test-id style.
    code: 'input[autocomplete="one-time-code"], input[data-testid*="verificationCode" i]',
    verify: '[data-testid*="verify" i][data-testid$="button"]',
  },
  /** Synthetic placeholders: the real senders are seeded per scope Q6. */
  verificationSenders: ['no-reply@paycom.example'],
});
