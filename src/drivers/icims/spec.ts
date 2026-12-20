// iCIMS as data (R48, R49): where it lives, how its pages show it, what is never clicked. Detection
// (`detect/markers/icims.ts`) and the URL resolver read these rules from here. Markers and controls
// come from a capture of a public posting (careers-<co>.icims.com, December 2026); the pages after
// the email step are unverified until a live account exists, like Workday's (scope Q3).
import type { KnownTarget } from '../../types.ts';
import { defineSpec } from '../kit/spec.ts';

/** iCIMS's own hosts that never serve an employer's postings. */
const serviceHosts = ['www', 'api', 'cdn', 'login', 'developer', 'developers', 'community', 'help', 'status', 'support', 'care', 'mail'];

/** One label per employer portal: careers-<co>, uscareers-<co>, jobs-<co>, <co>. */
export const icimsHost = new RegExp(`^(?!(?:${serviceHosts.join('|')})\\.)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\\.icims\\.com$`);

/** `/jobs/<id>[/<slug>]/<page>`: the posting, its login, its candidate pages. */
const postingPath = /^\/jobs\/(\d{1,12})(?:\/([\w%.~-]{1,200}))?\/(?:job|login|candidate|apply)$/;

export function icimsTarget(host: string, jobId: string, slug?: string): KnownTarget {
  const tenant = icimsHost.exec(host)?.[1] ?? host;
  // The posting's apply route: the hosted page frames the login and the application pages after it.
  const posting = `https://${host}/jobs/${jobId}${slug ? `/${slug}` : ''}/job`;
  return { ats: 'icims', tenant, jobId, applyUrl: `${posting}?mode=apply&apply=yes` };
}

/** iCIMS's own page-step buttons: server-rendered, each posts its form to reach the next page. */
export const pageSteps = [
  '#enterEmailSubmitButton', '#loginSubmitButton', '#createAccountSubmitButton', '#verifyCodeButton',
  'input[type="submit"].iCIMS_NextButton', 'button[type="submit"].iCIMS_NextButton',
];

export const icimsSpec = defineSpec({
  ats: 'icims',
  name: 'iCIMS',
  urls: {
    hostPattern: icimsHost,
    path: postingPath,
    target: (host, [jobId, slug]) => icimsTarget(host, jobId!, slug),
  },
  markers: {
    // The portal's own wrapper, on the posting, login and application pages alike.
    selectors: ['.iCIMS_MainWrapper', 'form#enterEmailForm'],
    // An employer's careers page (and the hosted page itself) frames the portal.
    embed: ['iframe#icims_content_iframe', 'iframe[src*=".icims.com/jobs/"]'],
  },
  fields: {
    labels: {
      'Zip/Postal Code': 'address.postalCode',
      'Address Line 1': 'address.line1',
      'Address 1': 'address.line1',
      'State/Province': 'address.state',
    },
  },
  buttons: {
    advance: ['Next', 'Save and Continue', 'Continue'],
    final: ['Submit Application', 'Submit', 'Finish', 'Complete Application', 'Apply for this job online'],
    dangerous: [
      { class: 'submit', selector: '#iCIMS_SubmitApplication' },
      { class: 'submit', name: /^\s*submit( application)?\s*$/i },
      // The email step starts a sign-in or an account; in a dry run it is never pressed.
      { class: 'sign-in', selector: '#enterEmailSubmitButton' },
      { class: 'sign-in', selector: '#loginSubmitButton' },
      { class: 'create-account', selector: '#createAccountSubmitButton' },
      // Confirming the emailed code creates the account.
      { class: 'create-account', selector: '#verifyCodeButton' },
      { class: 'send-verification', name: /\b(send|resend|email)\b.*\b(code|verification|link)\b/i },
    ],
  },
  /** Synthetic placeholders: the real senders are seeded per scope Q6. */
  verificationSenders: ['no-reply@icims.example', 'noreply@talent.icims.example'],
  // E-signatures and consents are always the candidate's call (R49).
  candidateOnly: {
    selectors: ['.iCIMS_ESignature', '[name*="signature" i]', '[id*="signature" i]', '[name*="esign" i]', '[id*="esign" i]', '#accept_gdpr'],
    labels: /\b(e-?signature|electronic signature|signature|i agree|i accept|i certify|i consent)\b/i,
  },
});
