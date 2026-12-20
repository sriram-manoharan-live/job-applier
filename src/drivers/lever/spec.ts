// Lever as data (R49, R48): where it lives, how its pages show it, what is never clicked. Detection
// (`detect/markers/lever.ts`) and the URL resolver read these rules from here. The selectors come from
// a read-only capture of Lever's own public demo posting (R30), not from memory.
import { defineSpec } from '../kit/spec.ts';

/** Lever's posting ids are UUIDs. */
const postingId = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

export const leverSpec = defineSpec({
  ats: 'lever',
  name: 'Lever',
  urls: {
    hosts: ['jobs.lever.co', 'jobs.eu.lever.co'],
    // The posting page and its `/apply` page name the same job; the target always opens `/apply`.
    path: new RegExp(`^/([\\w.-]+)/(${postingId})(?:/apply)?$`, 'i'),
    target: (host, [boardToken, jobId]) => ({
      ats: 'lever', boardToken: boardToken!, jobId: jobId!.toLowerCase(),
      applyUrl: `https://${host}/${boardToken!}/${jobId!.toLowerCase()}/apply`,
    }),
  },
  markers: {
    // `form#application-form` alone is Greenhouse's id too: Lever's form is the one holding `.application-question` blocks.
    selectors: ['form#application-form:has(.application-question)'],
    embed: ['#lever-jobs-container', 'iframe[src*="jobs.lever.co"]', 'iframe[src*="jobs.eu.lever.co"]'],
  },
  fields: {
    labels: {
      'Full name': 'person.fullName',
      Email: 'contact.email',
      Phone: 'contact.phone',
      'Current location': 'location',
      'Current company': 'experience.0.company',
      'LinkedIn URL': 'links.linkedin',
      'Github URL': 'links.github',
      'GitHub URL': 'links.github',
      'Portfolio URL': 'links.website',
      'Other Website URL': 'links.website',
      'Are you eligible to work in the United States?': 'workAuthorization.authorizedUS',
    },
  },
  // Custom questions are `<div class=application-label>` text beside a bare select or textarea.
  questions: { container: '.application-question', label: '.application-label' },
  pages: { review: ['[data-review-summary]'] },
  buttons: {
    // Sending is Lever's "Submit application" button (a plain button that triggers the captcha, then a hidden real submit).
    // Neither is ever clicked by the driver (R15); `submitApplication` alone reaches the first, behind R17.
    dangerous: [
      { class: 'submit', selector: 'form#application-form #btn-submit' },
      { class: 'submit', selector: 'form#application-form #hcaptchaSubmitBtn' },
      { class: 'submit', role: 'button', name: /submit application/i },
    ],
  },
  /** Synthetic placeholders: the real senders are seeded per scope Q6. */
  verificationSenders: ['no-reply@lever.example', 'no-reply@hire.lever.example'],
  // Lever has no candidate accounts; a sign-in form inside an application is an unexpected wall (R20).
  accountWall: ['form#application-form input[type="password"]', '[data-login-wall]'],
});
