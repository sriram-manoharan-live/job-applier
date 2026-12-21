// CEIPAL career portals as data (R54). Staffing agencies serve the ".:: CEIPAL Career Portal ::." pages from
// <agency>.ceipal.com/careers_v3/, jobsapi.ceipal.com/APISource/ or their own domains (careers_v2/), with job details
// rendered in the page, so there is no URL rule: the portal is known by its own modals. "Apply Now" opens "Apply
// without Registration" (guest apply: names, email, phone, address, resume, a typed image captcha and a terms box,
// then Apply); "Easy Apply" registers an account and is never used. Seen on live portal pages, December 2026.
import { defineSpec } from '../kit/spec.ts';

const modal = '#apply_without_registration';

export const ceipalSpec = defineSpec({
  ats: 'ceipal',
  name: 'CEIPAL',
  // Its two apply modals, by their own ids, and the guest form's own first field.
  markers: { selectors: [`${modal} form#application_form`, '#apply_with_registration.apply_with_registration', 'input#easy_firstname'] },
  start: [`a[data-target="${modal}"]`, 'a.showAtsApply'],
  // Its labels are unreliable (the phone's names another input), so every field is mapped by its own id.
  fields: {
    selectors: {
      [`${modal} #easy_firstname`]: 'person.firstName',
      [`${modal} #easy_lastname`]: 'person.lastName',
      [`${modal} #easy_email`]: 'contact.email',
      [`${modal} #easy_mobile_number`]: 'contact.phone',
      [`${modal} input[name="address"]`]: 'address.line1',
      [`${modal} input[type="file"][name="resume"]`]: 'resume',
    },
  },
  buttons: {
    final: ['Apply', 'Submit'],
    dangerous: [
      { class: 'submit', selector: '#btn_apply_job_without_reg1', name: /\b(?:apply|submit|send)\b/i },
      { class: 'submit', selector: 'input.crsAp-btn', name: /\b(?:apply|submit|send)\b/i },
      // Easy Apply registers an account.
      { class: 'create-account', selector: '#apply_with_registration_btn' },
    ],
  },
  // The typed captcha and the terms box are the candidate's (R18, R54).
  candidateOnly: { selectors: ['input[name="captcha"]', 'input[name="terms_conditions"]'], always: true },
  verificationSenders: [],
});
