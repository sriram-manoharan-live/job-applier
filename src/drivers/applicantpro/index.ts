// ApplicantPro (R54), on the driver kit (`spec.ts`): "Continue with email" opens its identity card, which follows the
// Workday account rule with a mailed one-time code (R20, R21, `kit/account.ts`); the application past it is walked by
// the shared walker. It never submits.
import { createSubmitter } from '../submit.ts';
import { defineDriver, submitButton, type DriverHooks } from '../kit/define.ts';
import { applicantproSpec } from './spec.ts';

/** Its hooks, so tests can build it with their own timing. */
export const hooks: DriverHooks = {
  // Only the submission gate calls this, with its one-time token (R17).
  submitApplication: createSubmitter(submitButton),
  // The wording of ApplicantPro's code mail is unverified (Q6): without a match the candidate is asked.
  verificationEmail: { codePattern: /^Your ApplicantPro verification code is (\d{6})\.$/ },
};

export default defineDriver(applicantproSpec, hooks);
