// UKG Pro Recruiting (R49), on the driver kit: its URL rules, markers, dangerous controls and account
// controls are its spec (`spec.ts`). The candidate signs in on UKG's own sign-in host before applying;
// the kit's account step follows the Workday rule there (R20). It never submits.
import { createSubmitter } from '../submit.ts';
import { defineDriver, submitButton, type DriverHooks } from '../kit/define.ts';
import { ukgSpec } from './spec.ts';

/** Its hooks, so tests can build it with their own timing. */
export const hooks: DriverHooks = {
  // Only the submission gate calls this, with its one-time token (R17).
  submitApplication: createSubmitter(submitButton),
  // The wording of UKG's account code mail is unverified (Q6): without a match the candidate is asked.
  verificationEmail: { codePattern: /^Your UKG verification code is (\d{6})\.$/ },
};

export default defineDriver(ukgSpec, hooks);
