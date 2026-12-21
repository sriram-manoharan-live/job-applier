// Freshteam (Freshworks) career sites as data (R54). Postings live at <tenant>.freshteam.com/jobs/<id>/<slug>; the
// application form is on the posting itself (`#applicant-form`), shown by its "Apply Now" (a link to `#applicant-form`
// whose script unhides it), with untied labels in `.form-group` rows, a resume upload that parses the file, and a
// reCAPTCHA checkbox the candidate ticks (a visible one stops the run, R18). Submit Application sends. No candidate
// account. Seen on a live posting, December 2026.
import { defineSpec } from '../kit/spec.ts';

const host = /^([a-z0-9][a-z0-9-]{0,62})\.freshteam\.com$/;

export const freshteamSpec = defineSpec({
  ats: 'freshteam',
  name: 'Freshteam',
  urls: {
    hostPattern: host,
    path: /^\/jobs\/([\w-]{8,20})(?:\/([\w-]{1,200}))?$/,
    target: (hostname, [jobId, slug]) => ({
      ats: 'freshteam', tenant: host.exec(hostname)![1]!, jobId: jobId!,
      applyUrl: `https://${hostname}/jobs/${jobId!}${slug ? `/${slug}` : ''}`,
    }),
  },
  // Freshteam's own field names (Rails nested attributes for the applicant's lead).
  markers: { selectors: ['input[name="applicant[lead_attributes[first_name]]"]', 'input[name="applicant[lead_attributes[email]]"]'] },
  fields: {
    selectors: {
      'input[name="applicant[lead_attributes[first_name]]"]': 'person.firstName',
      'input[name="applicant[lead_attributes[last_name]]"]': 'person.lastName',
      'input[name="applicant[lead_attributes[email]]"]': 'contact.email',
      'input[name="applicant[lead_attributes[mobile]]"]': 'contact.phone',
      'input[name="applicant[lead_attributes[resumes_attributes][][content]]"]': 'resume',
    },
  },
  questions: { container: '.form-group', label: 'label' },
  // "Apply Now", which the guard refuses by its name: `index.ts` stops when the form stays closed.
  start: ['a[href="#applicant-form"]'],
  buttons: {
    final: ['Submit Application'],
    dangerous: [
      { class: 'submit', selector: '#submit-button', name: /\b(?:submit|send|apply)\b/i },
      { class: 'submit', role: 'button', name: /^\s*submit(?: application)?\s*$/i },
    ],
  },
  candidateOnly: { labels: /\b(consent|privacy|terms|i agree)\b/i },
  verificationSenders: [],
});
