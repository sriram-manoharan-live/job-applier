// SAP SuccessFactors Recruiting as data (R49). Seen on live postings, December 2026:
//
// - Hosted career sites: career<N>.successfactors.com|eu and career<N>.sapsf.com|eu, one site per employer named by
//   its `company` id; a posting is /career?company=<id>&career_ns=job_listing&career_job_req_id=<n> (older links:
//   /sfcareer/jobreqcareer?jobId=<n>&company=<id>). Its Apply buttons (#applyButton_top, #applyButton_bottom) post the
//   page's form (#careerform) natively, to the sign-in page.
// - Recruiting Marketing (RMK) sites on the employer's own domain (jobs.<co>.com, <co>careers.com): a posting page
//   whose Apply Now (href /talentcommunity/apply/<id>/) runs page script that posts the job, then a form, to the
//   hosted sign-in. The run never presses it (its words read as sending): it stops there for the candidate.
// - Account-based: sign in (email, password; some tenants add a reCAPTCHA) or create an account (email twice,
//   password twice, at most 18 characters, names, phone, country, and the data privacy statement, which opens in a
//   dialog to accept; tenants that verify the email ask for a mailed code in its OTP container). The Workday account
//   rule applies (R20).
//
// The application page behind the sign-in was not seen live (no account was created): its selectors here are the
// ones SuccessFactors' own pages use around it, and the fixture is synthetic in those conventions.
import { defineSpec } from '../kit/spec.ts';

/** A hosted career site's host. */
export const hostedHost = /^career\d{0,3}\.(?:successfactors|sapsf)\.(?:com|eu)$/;
/** A job requisition id. */
const reqId = /^\d{1,12}$/;

/** The posting's Apply buttons, which post the page's form to the sign-in page (page steps, not sends). */
export const applyButtons = ['#applyButton_top', '#applyButton_bottom'];
/** The sign-in form's button (it has no id) and the create-account form's. */
export const signInButton = '.extLoginFormContent .button_row button';
export const createButton = '#fbclc_createAccountButton';
/** An RMK posting's Apply Now: on the employer's own domain, SuccessFactors' hand-off to its sign-in. */
export const rmkApply = '.jobDisplayShell a[href*="/talentcommunity/apply/"]';

export const successfactorsSpec = defineSpec({
  ats: 'successfactors',
  name: 'SAP SuccessFactors',
  urls: {
    hostPattern: hostedHost,
    path: /^\/(?:career|careers|sfcareer\/jobreqcareer)$/,
    query: { company: /[A-Za-z0-9_-]{1,60}/ },
    target: (host, _groups, params) => {
      const company = params.get('company')!;
      const jobId = params.get('career_job_req_id') ?? params.get('jobId');
      if (!jobId || !reqId.test(jobId)) return undefined;
      return {
        ats: 'successfactors', tenant: company, jobId,
        applyUrl: `https://${host}/career?company=${encodeURIComponent(company)}&career_ns=job_listing&career_job_req_id=${jobId}`,
      };
    },
  },
  markers: {
    // The hosted site's own form (every page of it carries the company id), its Apply buttons, and an RMK posting's
    // apply hand-off inside RMK's job display.
    selectors: ['#careerform #career_company', '#careerform [id^="applyButton_"]', rmkApply],
    embed: ['iframe[src*=".successfactors.com/career"]', 'iframe[src*=".successfactors.eu/career"]', 'iframe[src*=".sapsf.com/career"]', 'iframe[src*=".sapsf.eu/career"]'],
  },
  // SuccessFactors labels end in a colon and ask for the email twice.
  fields: {
    labels: {
      'Retype Email Address': 'contact.email', 'Confirm Email Address': 'contact.email',
      'Country/Region of Residence': 'address.country', 'Cell Phone': 'contact.phone',
    },
  },
  buttons: {
    dangerous: [
      // The application's own Apply; the posting's Apply buttons only open the sign-in page.
      { class: 'submit', selector: 'button:not([id^="applyButton_"]), input[type="submit"]', name: /^\s*apply\s*$/i },
      { class: 'submit', role: 'button', name: /^\s*submit(?: application)?\s*$/i },
      { class: 'send-verification', name: /(send|resend).*(code|verification)/i },
    ],
  },
  start: applyButtons,
  // E-signatures are the candidate's (R49). The data privacy statement is asked once per company (`consent.ts`).
  candidateOnly: { labels: /\b(?:e-?signature|electronic signature|signature)\b/i },
  account: {
    markers: ['#careerform .extLoginFormContent #username', `#careerform ${createButton}`],
    toCreate: 'a[href*="login_ns=register"]',
    email: '#username, #fbclc_userName',
    password: '#password, #fbclc_pwd',
    verifyPassword: '#fbclc_pwdConf',
    fields: {
      '#fbclc_emailConf': 'contact.email',
      '#fbclc_fName': 'person.firstName',
      '#fbclc_lName': 'person.lastName',
      '#fbclc_phoneNumber': 'contact.phone',
      '#fbclc_country': 'address.country',
    },
    consent: '#dataPrivacyId',
    consentAccept: '[role="dialog"] button:text-is("Accept")',
    passwordLength: 18,
    signIn: signInButton,
    create: createButton,
    // The create-account page holds an empty #otpContainer, where tenants that verify the email ask for the mailed code.
    code: '#otpContainer input',
    verify: '#otpContainer button',
  },
  /** Synthetic placeholder: the real senders are seeded per scope Q6. */
  verificationSenders: ['no-reply@successfactors.example'],
});
