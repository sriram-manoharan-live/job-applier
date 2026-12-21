// ClearCompany as data (R54). A board at apply.clearcompany.com/<company>?jobId=<uuid> (where the old
// <company>.hrmdirect.com sites now redirect) links each posting's Apply to
// <company>.clearcompany.com/careers/jobs/<uuid>/apply: a first step of names, email twice, mobile, a text-message
// opt-in and a "consider me for other positions" question, then Continue; "I Already Have An Account" signs in
// instead (never pressed). Labels sit beside their inputs in `.form-group` rows. Seen on a live posting, December 2026.
import { defineSpec } from '../kit/spec.ts';

const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const host = /^([a-z0-9][a-z0-9-]{0,62})\.clearcompany\.com$/;
const posting = new RegExp(`^${uuid}$`, 'i');

export const clearcompanySpec = defineSpec({
  ats: 'clearcompany',
  name: 'ClearCompany',
  urls: {
    hostPattern: host,
    // A posting on the company's own host, or the shared board's link to one (its job in `jobId`).
    path: new RegExp(`^/(?:careers/jobs/(${uuid})(?:/apply)?|([a-z0-9][a-z0-9-]{0,62}))$`, 'i'),
    target: (hostname, [jobId, board], params) => {
      const company = host.exec(hostname)![1]!;
      if (jobId) {
        return { ats: 'clearcompany', tenant: company, jobId: jobId.toLowerCase(), applyUrl: `https://${hostname}/careers/jobs/${jobId.toLowerCase()}/apply` };
      }
      const linked = params.get('jobId');
      if (company !== 'apply' || !linked || !posting.test(linked)) return undefined;
      const tenant = board!.toLowerCase();
      return { ats: 'clearcompany', tenant, jobId: linked.toLowerCase(), applyUrl: `https://${tenant}.clearcompany.com/careers/jobs/${linked.toLowerCase()}/apply` };
    },
  },
  // ClearCompany's own localisation keys on its apply form.
  markers: { selectors: ['form#personal-info-form', 'button.have-account-button[data-localized-key]', '[data-localized-key="forms.application.continue"]'] },
  fields: {
    selectors: {
      'input.first-name': 'person.firstName',
      'input.last-name': 'person.lastName',
      'input.email': 'contact.email',
      'input.email-confirm': 'contact.email',
      'input.mobile-number': 'contact.phone',
    },
  },
  questions: { container: '.form-group', label: 'label' },
  buttons: {
    advance: ['Continue'],
    final: ['Submit Application', 'Submit'],
    dangerous: [
      { class: 'sign-in', selector: 'button.have-account-button' },
      { class: 'submit', role: 'button', name: /^\s*submit(?: application)?\s*$/i },
    ],
  },
  // Text-message consent, signatures and attestations are the candidate's (R54).
  candidateOnly: { selectors: ['[name="sms-opt-in"]'], labels: /\b(signature|attest|i certify)\b/i },
  verificationSenders: [],
});
