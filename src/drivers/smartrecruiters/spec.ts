// SmartRecruiters as data (R49): where it lives, how its pages show it, what is never clicked.
// Detection (`detect/markers/smartrecruiters.ts`) and the URL resolver read these rules from here.
import { defineSpec } from '../kit/spec.ts';

const host = 'jobs.smartrecruiters.com';
const company = '([\\w-]+)';
const uuid = '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})';

/**
 * Three shapes: a posting page `/<Company>/<postingId>[-slug]`, the oneclick apply page
 * `/oneclick-ui/company/<Company>/publication/<uuid>` and the short link `/ni/<Company>/<uuid>`.
 * Group 1 is the whole path, then (company, id) once per shape.
 */
const path = new RegExp(
  `^(/(?:oneclick-ui/company/${company}/publication/${uuid}|ni/${company}/${uuid}|${company}/(\\d{6,20})(?:-[\\w%.-]*)?))$`, 'i');

export const smartrecruitersSpec = defineSpec({
  ats: 'smartrecruiters',
  name: 'SmartRecruiters',
  urls: {
    hosts: [host, 'careers.smartrecruiters.com'],
    path,
    target: (hostname, [route, ...rest]) => {
      const at = [0, 2, 4].find((index) => rest[index] !== undefined)!;
      return {
        ats: 'smartrecruiters', boardToken: rest[at]!, jobId: rest[at + 1]!, applyUrl: `https://${hostname}${route!}`,
      };
    },
  },
  markers: {
    // The oneclick form, and a posting page's own apply link into it.
    selectors: ['oc-oneclick-form', 'form[data-test="oneclick-form"]', 'a[href*="/oneclick-ui/"]', 'a[data-test="apply-link"]'],
    embed: ['iframe[src*="jobs.smartrecruiters.com"]'],
  },
  pages: { review: ['[data-test="oneclick-review"]'] },
  buttons: {
    advance: ['Next', 'Continue'],
    final: ['Submit', 'Send application'],
    dangerous: [
      { class: 'submit', selector: '[data-test="oneclick-submit"]' },
      { class: 'submit', role: 'button', name: /^\s*(submit|send) application\s*$/i },
      // Profile import goes through another company's sign-in or reads a file: the form is filled from the profile.
      { class: 'sign-in', selector: '[data-test="import-profile"] button, [data-test="import-profile"] a' },
      { class: 'sign-in', name: /^\s*(import|apply|sign in) (with|from|using) (linkedin|indeed|smartprofile|google|facebook)\b/i },
      { class: 'sign-in', role: 'button', name: /^\s*sign in\s*$/i },
      { class: 'create-account', name: /create (an )?(account|smartprofile)/i },
      { class: 'send-verification', name: /(send|resend|email).*(code|verification)/i },
    ],
  },
  /** Synthetic placeholders until confirmed: the real senders are seeded per scope Q6. */
  verificationSenders: ['no-reply@smartrecruiters.example', 'noreply@smartrecruiters.example'],
  accountWall: ['[data-test="smartprofile-sign-in"]', 'input[type="password"]'],
});
