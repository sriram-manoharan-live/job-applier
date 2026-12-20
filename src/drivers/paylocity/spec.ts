// Paylocity Recruiting as data (R49). Postings live at recruiting.paylocity.com/Recruiting/Jobs/Details/<id>;
// the application is /Recruiting/Jobs/Apply/<id>, three steps ("Step 1 of 3"), with no candidate account.
// Its fields carry `data-automation-id`s whose labels are not tied to them, so the field map goes by id.
// Seen on a live posting, December 2026.
import { defineSpec } from '../kit/spec.ts';

export const paylocitySpec = defineSpec({
  ats: 'paylocity',
  name: 'Paylocity',
  urls: {
    hosts: ['recruiting.paylocity.com'],
    path: /^\/Recruiting\/Jobs\/(?:Details|Apply)\/(\d{1,12})$/i,
    target: (host, [jobId]) => ({ ats: 'paylocity', jobId: jobId!, applyUrl: `https://${host}/Recruiting/Jobs/Apply/${jobId!}` }),
  },
  markers: { selectors: ['#pcty-wr-apply-info', 'a.apply-link-marker[href*="/Recruiting/Jobs/Apply/"]'] },
  fields: {
    automationIds: {
      infoFirstName: 'person.firstName',
      infoLastName: 'person.lastName',
      infoPreferredName: 'preferredName',
      infoEmail: 'contact.email',
      infoCellPhone: 'contact.phone',
      infoLinkedIn: 'links.linkedin',
      'public-site-address-address-1': 'address.line1',
      'public-site-address-address-2': 'address.line2',
      'public-site-address-city': 'address.city',
      'public-site-address-zip': 'address.postalCode',
      'public-site-address-us-state-input-base': 'address.state',
      'public-site-address-country-input-base': 'address.country',
    },
    // A tenant can require the resume before the form ("Apply with resume"): its upload has no label.
    selectors: { '#btn-forceResume': 'resume', '#btn-resume': 'resume' },
  },
  // OneTrust's banner here offers only Accept: it is closed, never accepted. The page's own notice banner (after a
  // resume it could not read: "please complete the application below") is dismissed, so it is not taken for an error.
  dismiss: ['#onetrust-reject-all-handler', 'button.onetrust-close-btn-handler', '[data-automation-id="apply-page-banner-dismiss"]'],
  buttons: {
    advance: ['Next Step'],
    final: ['Submit Application'],
    dangerous: [
      // The footer button is "Next Step" until the last step, where it sends: by its name there.
      { class: 'submit', selector: '[data-automation-id="btnNext"]', name: /\bsubmit\b/i },
      { class: 'submit', role: 'button', name: /^\s*submit(?: application)?\s*$/i },
    ],
  },
  // The applicant's electronic signature, acknowledgements and consent to texts are the candidate's (R49).
  candidateOnly: { selectors: ['[id^="acknowledgements."]', '[data-automation-id*="signature" i]', '[id*="eSignature" i]', '[id="info.smsOptedIn"]'], always: true },
  verificationSenders: [],
});
