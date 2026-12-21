// Paycor Recruiting (formerly Newton, "gnewton") as data (R54). Postings live at
// recruitingbypaycor.com/career/JobIntroduction.action?clientId=<32 hex>&id=<32 hex>, often framed on the employer's
// own careers page; the application is SubmitResume.action with the same two parameters: one long page of tied
// labels, screening questions in `.gnewtonSectionClass` blocks, references and work history (repeated labels, left
// to the candidate), voluntary self-identification and a privacy acknowledgement, then Submit. No candidate account.
// Seen on a live posting, December 2026.
import { defineSpec } from '../kit/spec.ts';

const hex32 = /[0-9a-f]{32}/;

export const paycorSpec = defineSpec({
  ats: 'paycor',
  name: 'Paycor',
  urls: {
    hosts: ['recruitingbypaycor.com', 'www.recruitingbypaycor.com'],
    path: /^\/career\/(?:JobIntroduction|SubmitResume)\.action$/,
    query: { clientId: hex32, id: hex32 },
    target: (_host, _groups, params) => {
      const clientId = params.get('clientId')!;
      const jobId = params.get('id')!;
      return {
        ats: 'paycor', tenant: clientId, jobId,
        applyUrl: `https://recruitingbypaycor.com/career/SubmitResume.action?clientId=${clientId}&id=${jobId}`,
      };
    },
  },
  markers: {
    selectors: ['div.gnewtonSubmitResume', '#gnewtonResumeFormTitle', 'form#gravityApplyJob'],
    embed: ['iframe[src*="recruitingbypaycor.com/career/"]'],
  },
  fields: {
    labels: { 'Mobile Phone': 'contact.phone', 'Address': 'address.line1', 'Postal Code': 'address.postalCode' },
    // The candidate's own fields by id: references below repeat their labels, and a repeated label is never guessed at.
    selectors: {
      '#uploadResumeInput': 'resume', 'input#firstName': 'person.firstName', 'input#lastName': 'person.lastName', 'input#email': 'contact.email',
    },
  },
  questions: { container: '.gnewtonSectionClass', label: '.gnewtonQuestionLabelClass label' },
  buttons: {
    final: ['Submit'],
    dangerous: [
      { class: 'submit', selector: 'button.gnewtonSubmitBtn', name: /\b(?:submit|send|apply)\b/i },
      { class: 'submit', role: 'button', name: /^\s*submit\s*$/i },
    ],
  },
  // The privacy acknowledgement is the candidate's (R54).
  candidateOnly: { selectors: ['#gnewtonPrivacyPolicyInfo'], labels: /\b(signature|i certify|attest)\b/i, always: true },
  verificationSenders: [],
});
