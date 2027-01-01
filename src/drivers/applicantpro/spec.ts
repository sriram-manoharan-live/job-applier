// ApplicantPro as data (R54). Postings live at <company>.applicantpro.com/jobs/<id> (shared as
// www.applicantpro.com/openings/<company>/jobs/<id>/…); the posting's own card starts the application by identity:
// "Continue with email" asks for the address ("We'll look up your account or create a new one") and verifies it with
// a one-time code. So ApplicantPro is account-based, code only: the Workday rule applies (R20). Seen on a live
// posting, December 2026; the code screen and the application past it are from ApplicantPro's own wording there (the
// live run never asks for a code).
import { defineSpec } from '../kit/spec.ts';

const host = /^([a-z0-9][a-z0-9-]{0,62})\.applicantpro\.com$/;

export const applicantproSpec = defineSpec({
  ats: 'applicantpro',
  name: 'ApplicantPro',
  urls: {
    hostPattern: host,
    path: /^\/(?:openings\/([a-z0-9][a-z0-9-]{0,62})\/)?jobs\/(\d{4,10})(?:\.html|\/[^?#]{0,200})?$/,
    target: (hostname, [shared, jobId]) => {
      const sub = host.exec(hostname)![1]!;
      // A share link names the company in its path, on www; a company's own host never has that path.
      const company = sub === 'www' ? shared : shared ? undefined : sub;
      if (!company || company === 'www') return undefined;
      return { ats: 'applicantpro', tenant: company, jobId: jobId!, applyUrl: `https://${company}.applicantpro.com/jobs/${jobId!}` };
    },
  },
  markers: { selectors: ['#inline_auth .inline-auth-card', 'button.identity-choice__option', 'div.inline-auth-apply-anchor'] },
  start: ['button.identity-choice__option[aria-label="Continue with email"]'],
  buttons: {
    final: ['Submit Application', 'Submit'],
    dangerous: [{ class: 'submit', role: 'button', name: /^\s*submit(?: application)?\s*$/i }],
  },
  candidateOnly: { labels: /\b(signature|attest|i certify|consent)\b/i },
  account: {
    markers: ['.inline-auth-card .screen-email-entry', '.inline-auth-card input[autocomplete="one-time-code"]'],
    email: '.screen-email-entry input[type="email"]',
    // The card's one call to action: Continue on the email screen, Verify on the code screen.
    create: '.inline-auth-card__cta-slot button',
    code: '.inline-auth-card input[autocomplete="one-time-code"]',
    verify: '.inline-auth-card__cta-slot button',
  },
  /** Synthetic placeholders: the real senders are seeded per scope Q6. */
  verificationSenders: ['no-reply@applicantpro.example'],
});
