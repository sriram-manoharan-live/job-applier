// Comeet (now Spark Hire Recruit) as data (R54). Postings live at
// www.comeet.com/jobs/<company>/<companyUid>/<slug>/<positionUid>; "Apply for this job" opens the application in a
// frame served by comeet.co (`/jobs/<companyUid>/<positionUid>/apply`), which employers also embed on their own
// sites. Its form has tied labels, a résumé upload, screening questions in `li.question` fieldsets and a data
// consent box. No candidate account. Seen on a live posting, December 2026.
import { defineSpec } from '../kit/spec.ts';

/** Comeet's company and position ids: two hex digits, a dot, three hex digits (a position may carry a suffix). */
const uid = '[0-9A-F]{2}\\.[0-9A-F]{3}';

export const comeetSpec = defineSpec({
  ats: 'comeet',
  name: 'Comeet',
  urls: {
    hosts: ['www.comeet.com', 'comeet.com'],
    path: new RegExp(`^/jobs/([\\w.-]{1,80})/(${uid})/([\\w.-]{1,200})/(${uid}(?:-${uid})*)$`, 'i'),
    target: (_host, [company, companyUid, slug, positionUid]) => ({
      ats: 'comeet', tenant: companyUid!, boardToken: company!, jobId: positionUid!,
      applyUrl: `https://www.comeet.com/jobs/${company!}/${companyUid!}/${slug!}/${positionUid!}`,
    }),
  },
  markers: {
    // The posting's own apply button, and the application form (Angular) in Comeet's frame.
    selectors: ['button#showApplyForm', 'form#applyForm[name="applyForm"]', 'button.applyButton[ng-click="apply()"]'],
    embed: ['iframe[src*="comeet.co/jobs/"]'],
  },
  start: ['button#showApplyForm'],
  fields: { selectors: { '#inputTel': 'contact.phone', '#cv': 'resume' } },
  questions: { container: 'li.question', label: '.question-title' },
  buttons: {
    final: ['Submit application'],
    dangerous: [
      { class: 'submit', selector: 'button.applyButton', name: /\b(?:submit|send|apply)\b/i },
      { class: 'submit', role: 'button', name: /^\s*submit(?: application)?\s*$/i },
    ],
  },
  // The data-retention consent is the candidate's (R54).
  candidateOnly: { selectors: ['#gdprConsent'] },
  verificationSenders: [],
});
