// Zoho Recruit career sites as data (R54). Postings live at <tenant>.zohorecruit.<tld>/jobs/<Board>/<id>/<slug>;
// "I'm interested" opens the application on the same page: a Lyte form whose labels are not tied to their inputs
// (each row's `.crc-label-text` names it), ending in Submit Application. No candidate account is needed (signing in
// to the candidate portal is optional). Seen on a live posting, December 2026.
import { defineSpec } from '../kit/spec.ts';

/** The Zoho data centres a career site can be served from. */
const host = /^([a-z0-9][a-z0-9-]{0,62})\.zohorecruit\.(?:com|eu|in|com\.au|jp|ca|sa|com\.cn)$/;

export const zohorecruitSpec = defineSpec({
  ats: 'zohorecruit',
  name: 'Zoho Recruit',
  urls: {
    hostPattern: host,
    // The slug is optional, and an `/apply` suffix is never taken for one.
    path: /^\/jobs\/([A-Za-z0-9_-]{1,60})\/(\d{6,25})(?:\/(?!apply$)([^/]{1,200}))?(?:\/apply)?$/,
    target: (hostname, [board, jobId, slug]) => ({
      ats: 'zohorecruit', tenant: host.exec(hostname)![1]!, boardToken: board!, jobId: jobId!,
      applyUrl: `https://${hostname}/jobs/${board!}/${jobId!}${slug ? `/${slug}` : ''}`,
    }),
  },
  // Zoho's own Lyte components: the posting's apply button, the form's submit, and its record fields.
  markers: { selectors: ['#detail-page-applybtn', 'lyte-button#cw-submit-btn', 'crux-text-component[cx-prop-name^="rec-form_"]'] },
  start: ['#detail-page-applybtn button', 'button.cw-aply-job-action'],
  // The form shows a skeleton while it loads; its own submit button comes with it.
  ready: ['#cw-submit-btn button'],
  // Its cookie banner: "Decline non-essential", never "Accept all".
  dismiss: ['button.cookie-decline-btn'],
  fields: {
    selectors: {
      '[data-zcqa="manual_First_Name"]': 'person.firstName',
      '[data-zcqa="manual_Last_Name"]': 'person.lastName',
      '[data-zcqa="manual_Email"]': 'contact.email',
      '[data-zcqa="manual_Mobile"]': 'contact.phone',
      '[data-zcqa="manual_Phone"]': 'contact.phone',
    },
  },
  questions: { container: '.crc-form-row', label: '.crc-label-text' },
  buttons: {
    final: ['Submit Application'],
    dangerous: [
      // Its footer button, whatever it is renamed to, once it sends.
      { class: 'submit', selector: '#cw-submit-btn button', name: /\b(?:submit|send|apply)\b/i },
      { class: 'submit', role: 'button', name: /^\s*submit(?: application)?\s*$/i },
    ],
  },
  // Consents (data processing, privacy) are the candidate's (R49 rules, R54).
  candidateOnly: { labels: /\b(consent|privacy|terms|i agree)\b/i },
  verificationSenders: [],
});
