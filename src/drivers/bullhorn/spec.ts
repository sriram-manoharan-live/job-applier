// Bullhorn's Open Source Career Portal (OSCP) as data (R54). Staffing agencies host it on their own domains (often
// with hash routes, `#/jobs/<id>`), so there is no URL rule: the portal is known by its Angular components built on
// Bullhorn's Novo design system (app-job-list, app-job-details, novo-list, novo-control). A posting's "Apply Now"
// (`data-automation-id="apply-button"`) opens app-apply-modal: names, email, phone and a resume upload, often with a
// privacy consent, and its Submit sends (guest apply, no candidate account). The posting and its list were seen on a
// live agency portal, December 2026; the modal is from the portal's public open-source templates (the guard never
// presses "Apply Now", so the live run cannot open it).
import { defineSpec } from '../kit/spec.ts';

export const bullhornSpec = defineSpec({
  ats: 'bullhorn',
  name: 'Bullhorn',
  // Angular component tags with Novo elements inside them: only the OSCP renders both.
  markers: { selectors: ['app-job-details novo-button, app-job-details button[theme]', 'app-apply-modal', 'app-job-list novo-list'] },
  // "Apply Now", which the guard refuses by its name: `index.ts` stops when the modal stays closed.
  start: ['app-job-details [data-automation-id="apply-button"]', 'app-job-details button[theme="primary"]'],
  fields: { labels: { 'First Name': 'person.firstName', 'Last Name': 'person.lastName', 'Email': 'contact.email', 'Phone': 'contact.phone', 'Resume': 'resume' } },
  questions: { container: 'novo-control', label: 'label' },
  buttons: {
    final: ['Submit', 'Send Application'],
    dangerous: [
      { class: 'submit', selector: 'app-apply-modal button[type="submit"]', name: /\b(?:submit|send|apply)\b/i },
      { class: 'submit', role: 'button', name: /^\s*(?:submit|send application)\s*$/i },
    ],
  },
  // Privacy and data consents are the candidate's (R54).
  candidateOnly: { labels: /\b(consent|privacy|terms|gdpr|i agree)\b/i, always: true },
  verificationSenders: [],
});
