// UKG Pro Recruiting (UltiPro) as data (R49). Postings live at
// recruiting[2].ultipro.com/<tenant>/JobBoard/<board>/OpportunityDetail?opportunityId=<id>; the application is
// OpportunityApply, which signs the candidate in first on UKG's own sign-in host (an Auth0 login), so UKG is
// account-based: the Workday account rule applies (R20). Seen on a live posting, December 2026.
import { defineSpec } from '../kit/spec.ts';

const guid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
/** The sign-in form's own primary form; its submit button is the same element on every screen. */
const primary = 'form[data-form-primary="true"]';

export const ukgSpec = defineSpec({
  ats: 'ukg',
  name: 'UKG',
  urls: {
    hosts: ['recruiting.ultipro.com', 'recruiting2.ultipro.com'],
    path: new RegExp(`^/([A-Za-z0-9]{3,30})/JobBoard/(${guid.source})/(?:OpportunityDetail|OpportunityApply)$`, 'i'),
    query: { opportunityId: guid },
    target: (host, [tenant, board], params) => {
      const jobId = params.get('opportunityId')!;
      return {
        ats: 'ukg', tenant: tenant!, boardToken: board!, jobId,
        applyUrl: `https://${host}/${tenant!}/JobBoard/${board!}/OpportunityApply?opportunityId=${jobId}`,
      };
    },
  },
  // UKG's design-system elements and the posting's own title: both only on UKG's pages.
  markers: { selectors: ['ukg-nav-header', '[data-automation="opportunity-title"]', '[data-automation="opportunity-apply-flow"]'] },
  pages: { review: ['[data-automation="application-review"]'] },
  buttons: {
    final: ['Submit Application'],
    dangerous: [
      { class: 'submit', selector: '[data-automation="submit-application-button"]' },
      { class: 'submit', role: 'button', name: /^\s*submit(?: application)?\s*$/i },
      { class: 'send-verification', name: /(send|resend).*(code|verification|email)/i },
    ],
  },
  // E-signature and attestation fields are the candidate's (R49).
  candidateOnly: { selectors: ['[data-automation="electronic-signature"]', '[data-automation="applicant-attestation"]'], always: true },
  account: {
    hosts: ['signin-us.ultipro.com'],
    markers: [`${primary}:has(input#username), ${primary}:has(input#email)`],
    toCreate: 'a[href^="/u/signup"]',
    email: 'input#username, input#email',
    password: 'input[name="password"]',
    signIn: `${primary}:has(input#username) button[name="action"]`,
    create: `${primary}:has(input#email) button[name="action"]`,
    code: 'input#code',
    verify: `${primary}:has(input#code) button[name="action"]`,
  },
  /** Synthetic placeholders: the real senders are seeded per scope Q6. */
  verificationSenders: ['no-reply@ukg.example'],
});
