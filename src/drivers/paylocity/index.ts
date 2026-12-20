// Paylocity Recruiting (R49), on the driver kit (`spec.ts`): no candidate account; three steps walked by the
// shared walker; its address selects are a widget hook (`widgets.ts`). It never submits.
import { createSubmitter } from '../submit.ts';
import { defineDriver, submitButton, type DriverHooks } from '../kit/define.ts';
import { paylocitySpec } from './spec.ts';
import { addressLookup, inputSelect } from './widgets.ts';

/** Its hooks, so tests can build it with their own timing. */
export const hooks: DriverHooks = {
  widgets: [inputSelect, addressLookup],
  // Only the submission gate calls this, with its one-time token (R17).
  submitApplication: createSubmitter(submitButton),
};

export default defineDriver(paylocitySpec, hooks);
