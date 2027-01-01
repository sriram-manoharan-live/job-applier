// ClearCompany (R54), on the driver kit (`spec.ts`): its steps are walked by the shared walker and filled conservatively; "I Already Have An Account" is never pressed. It never submits.
import { createSubmitter } from '../submit.ts';
import { defineDriver, submitButton, type DriverHooks } from '../kit/define.ts';
import { clearcompanySpec } from './spec.ts';

/** Its hooks, so tests can build it with their own timing. */
export const hooks: DriverHooks = {
  // Only the submission gate calls this, with its one-time token (R17).
  submitApplication: createSubmitter(submitButton),
};

export default defineDriver(clearcompanySpec, hooks);
