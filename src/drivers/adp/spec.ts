// ADP Workforce Now recruitment as data (R49). A posting is the career center page with the client's `cid`
// and the posting's `jobId` in the query (`ccId` and `lang` kept when given); a `cid` alone is the whole
// board. The job description's Apply opens the application, which first asks for the candidate's name and
// email and mails a code (its "loginView"): an account-like step, so the Workday account rule applies
// (R20, R21). Seen on a live posting, December 2026; the code step's controls are unverified (Q3).
import { defineSpec } from '../kit/spec.ts';

const guid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const path = '/mascsr/default/mdf/recruitment/recruitment.html';

export const adpSpec = defineSpec({
  ats: 'adp',
  name: 'ADP Workforce Now',
  urls: {
    hosts: ['workforcenow.adp.com'],
    path: /^\/mascsr\/default\/mdf\/recruitment\/recruitment\.html$/,
    query: { cid: guid, jobId: /\d{1,20}(?:_\d{1,10})?/ },
    target: (host, _groups, params) => {
      const cid = params.get('cid')!;
      const jobId = params.get('jobId')!;
      const query = new URLSearchParams({ cid, jobId });
      const ccId = params.get('ccId');
      const lang = params.get('lang');
      if (ccId && /^\w{1,40}$/.test(ccId)) query.set('ccId', ccId);
      if (lang && /^[a-z]{2}_[A-Z]{2}$/.test(lang)) query.set('lang', lang);
      return { ats: 'adp', tenant: cid, jobId, applyUrl: `https://${host}${path}?${query}` };
    },
  },
  markers: {
    selectors: ['#recruitmentLeftNav', '#recruitment_jobDescription_apply', '[data-view-name="jobApplicationFlowView"]'],
  },
  // The job description's own Apply opens the application; it sends nothing.
  start: ['#recruitment_jobDescription_apply', '#recruitment_jobDescription_candidateApply'],
  // OneTrust's banner: refuse, never accept.
  dismiss: ['#onetrust-reject-all-handler', 'button.onetrust-close-btn-handler'],
  pages: { review: ['[data-view-name="reviewView"]'] },
  buttons: {
    final: ['Submit Application'],
    dangerous: [
      { class: 'submit', role: 'button', name: /^\s*submit(?: application)?\s*$/i },
      { class: 'send-verification', name: /(send|resend).*(code|verification)/i },
      // Signing in through a social account is the candidate's own.
      { class: 'sign-in', selector: '[id^="recruitment_login_signInWith"]' },
    ],
  },
  accountWall: ['[data-view-name="loginView"]'],
  candidateOnly: { selectors: ['[data-view-name="eSignatureView"]', '[id*="eSignature" i]', '[id*="attestation" i]'], always: true },
  account: {
    markers: ['[data-view-name="loginView"]'],
    email: '#guestEmail',
    fields: { '#guestFirstName': 'person.firstName', '#guestLastName': 'person.lastName' },
    // Continue mails the code that makes the candidate's ADP identity.
    create: '#recruitment_login_recaptcha',
    code: 'input[autocomplete="one-time-code"], [data-view-name="verificationCodeView"] input',
    verify: '[data-view-name="verificationCodeView"] [role="button"][aria-label="Verify"], [data-view-name="verificationCodeView"] button[aria-label="Verify"]',
  },
  /** Synthetic placeholders: the real senders are seeded per scope Q6. */
  verificationSenders: ['security-noreply@adp.example'],
});
