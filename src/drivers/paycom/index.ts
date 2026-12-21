// Paycom (R54), on the driver kit (`spec.ts`): Apply opens its account dialog, which follows the Workday account rule (R20, `kit/account.ts`); the application past it is walked by the shared walker. It never submits.
import { createSubmitter } from '../submit.ts';
import { defineDriver, submitButton, type DriverHooks } from '../kit/define.ts';
import { paycomSpec } from './spec.ts';

/** Its hooks, so tests can build it with their own timing. */
export const hooks: DriverHooks = {
  // Only the submission gate calls this, with its one-time token (R17).
  submitApplication: createSubmitter(submitButton),
  // The wording of Paycom's code mail is unverified (Q6): without a match the candidate is asked.
  verificationEmail: { codePattern: /^Your Paycom verification code is (\d{6})\.$/ },
};

export default defineDriver(paycomSpec, hooks);
