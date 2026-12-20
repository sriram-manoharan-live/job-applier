// ADP Workforce Now recruitment (R49), on the driver kit (`spec.ts`). The application opens from the job
// description's Apply; its name-and-email step mails a code, so it follows the Workday account rule (R20, R21).
// It never submits.
import { createSubmitter } from '../submit.ts';
import { defineDriver, submitButton, type DriverHooks } from '../kit/define.ts';
import { adpSpec } from './spec.ts';

/** Its hooks, so tests can build it with their own timing. */
export const hooks: DriverHooks = {
  // Only the submission gate calls this, with its one-time token (R17).
  submitApplication: createSubmitter(submitButton),
  // The code mail's wording is unverified (Q6): without a match the candidate is asked.
  verificationEmail: { codePattern: /^Your ADP verification code is (\d{6})\.$/ },
};

export default defineDriver(adpSpec, hooks);
