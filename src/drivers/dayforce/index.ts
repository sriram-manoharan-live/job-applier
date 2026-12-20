// Dayforce candidate portal (R49), on the driver kit (`spec.ts`). Applying without an account comes first;
// a tenant that requires one gets the Workday account rule (R20). Its Ant Design selects are a widget hook
// (`widgets.ts`); its date pickers are left to the candidate (a required one stops the walk at review there).
// It never submits.
import { createSubmitter } from '../submit.ts';
import { defineDriver, submitButton, type DriverHooks } from '../kit/define.ts';
import { dayforceSpec } from './spec.ts';
import { antSelect } from './widgets.ts';

/** Its hooks, so tests can build it with their own timing. */
export const hooks: DriverHooks = {
  // Only the submission gate calls this, with its one-time token (R17).
  submitApplication: createSubmitter(submitButton),
  widgets: [antSelect],
  // The wording of Dayforce's account code mail is unverified (Q6): without a match the candidate is asked.
  verificationEmail: { codePattern: /^Your Dayforce verification code is (\d{6})\.$/ },
};

export default defineDriver(dayforceSpec, hooks);
