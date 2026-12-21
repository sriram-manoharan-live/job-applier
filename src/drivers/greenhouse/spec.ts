// Greenhouse as data (R48): where it lives, how its pages show it, what is never clicked. Detection
// (`detect/markers/greenhouse.ts`) and the URL resolver read these rules from here.
import { defineSpec } from '../kit/spec.ts';

export const greenhouseSpec = defineSpec({
  ats: 'greenhouse',
  name: 'Greenhouse',
  urls: {
    hosts: ['boards.greenhouse.io', 'job-boards.greenhouse.io'],
    path: /^\/([\w-]+)\/jobs\/(\d+)$/,
    target: (host, [boardToken, jobId]) =>
      ({ ats: 'greenhouse', boardToken: boardToken!, jobId: jobId!, applyUrl: `https://${host}/${boardToken!}/jobs/${jobId!}` }),
  },
  markers: {
    // CEIPAL's guest form is also `form#application_form`, inside its own modal (R54): not Greenhouse's.
    selectors: ['form#application-form.application--form', 'form#application_form:not(#apply_without_registration *)'],
    embed: ['#grnhse_app', 'iframe#grnhse_iframe'],
  },
  buttons: {
    // The submit button and the email-verification "send code" control are never clicked (R15).
    dangerous: [
      { class: 'submit', selector: 'form#application-form button[type=submit]' },
      { class: 'submit', role: 'button', name: /submit application/i },
      // Any element: the resend control can be a link.
      { class: 'send-verification', name: /(send|resend|email).*(code|verification)/i },
    ],
  },
  /** Synthetic placeholders: the real senders are seeded per scope Q6. */
  verificationSenders: ['no-reply@greenhouse.example', 'no-reply@us.greenhouse-mail.example'],
});
