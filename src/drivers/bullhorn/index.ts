// Bullhorn's Open Source Career Portal (R54), on the driver kit (`spec.ts`): its apply modal is filled conservatively;
// consents are left to the candidate. No candidate account. The posting opens the modal only from "Apply Now", which
// the guard refuses by its name (R15), so a modal that is not open stops the run (`kit/gated.ts`). It never submits.
import { createSubmitter } from '../submit.ts';
import { defineDriver, submitButton, type DriverHooks } from '../kit/define.ts';
import { gatedSteps } from '../kit/gated.ts';
import { bullhornSpec } from './spec.ts';

export const notOpen = 'This Bullhorn career portal opens its application only from the posting\'s "Apply Now" button, which ' +
  'this tool never presses (it cannot tell opening a form from sending one). Apply in the browser yourself.';

const gate = { form: 'app-apply-modal input', openers: bullhornSpec.start, detail: notOpen };

/** Its hooks, so tests can build it with their own timing. */
export const hooks: DriverHooks = {
  // Only the submission gate calls this, with its one-time token (R17).
  submitApplication: createSubmitter(submitButton),
};

export const bullhorn = (own: DriverHooks = hooks) =>
  defineDriver(bullhornSpec, { ...own, steps: (ctx) => gatedSteps(ctx, bullhornSpec, own, gate) });

export default bullhorn();
