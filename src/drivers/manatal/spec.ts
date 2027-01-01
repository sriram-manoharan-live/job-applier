// Manatal career pages as data (R54). Postings live at www.careers-page.com/<company>/job/<id>; the application is
// <id>/apply: one page whose labels ("Full Name:", "Email:") are not tied to their inputs, a terms box, and an Apply
// button that sends. No candidate account. Seen on a live posting, December 2026.
import { defineSpec } from '../kit/spec.ts';

export const manatalSpec = defineSpec({
  ats: 'manatal',
  name: 'Manatal',
  urls: {
    hosts: ['www.careers-page.com', 'careers-page.com'],
    path: /^\/([a-z0-9][\w-]{0,60})\/job\/([A-Z0-9]{6,12})(?:\/apply)?$/i,
    target: (_host, [company, jobId]) => ({
      ats: 'manatal', boardToken: company!, jobId: jobId!,
      applyUrl: `https://www.careers-page.com/${company!}/job/${jobId!}/apply`,
    }),
  },
  // The page names its platform and loads its theme from Manatal's own bucket.
  markers: { selectors: ['meta[property="og:site_name"][content="Manatal"]', 'link[href*="manatal-backend-static"]'] },
  fields: { labels: { 'Full Name': 'person.fullName', 'Email': 'contact.email', 'Phone': 'contact.phone', 'Resume': 'resume' } },
  questions: { container: '.form-group', label: 'label' },
  buttons: {
    final: ['Apply'],
    dangerous: [
      { class: 'submit', selector: '#submit-id-submit', name: /\b(?:apply|submit|send)\b/i },
      { class: 'submit', role: 'button', name: /^\s*apply\s*$/i },
    ],
  },
  // The terms and privacy box is the candidate's (R54).
  candidateOnly: { selectors: ['input[name="terms_and_condition"]'], always: true },
  verificationSenders: [],
});
