// Paycor Recruiting (R54), on the driver kit (`spec.ts`): its one-page SubmitResume form is filled conservatively; repeated reference and history labels and the privacy acknowledgement are left to the candidate. It never submits.
import { createSubmitter } from '../submit.ts';
import { defineDriver, submitButton, type DriverHooks } from '../kit/define.ts';
import { paycorSpec } from './spec.ts';

/** Its hooks, so tests can build it with their own timing. */
export const hooks: DriverHooks = {
  // Only the submission gate calls this, with its one-time token (R17).
  submitApplication: createSubmitter(submitButton),
};

export default defineDriver(paycorSpec, hooks);
