// Freshteam career sites (R54), on the driver kit (`spec.ts`): the form on the posting is filled conservatively. It
// opens only from the posting's "Apply Now", which the guard refuses by its name (R15), so a form that is not open
// stops the run (`kit/gated.ts`); once open, its visible reCAPTCHA is the candidate's (R18). No candidate account. It
// never submits.
import { createSubmitter } from '../submit.ts';
import { defineDriver, submitButton, type DriverHooks } from '../kit/define.ts';
import { gatedSteps } from '../kit/gated.ts';
import { freshteamSpec } from './spec.ts';

export const notOpen = 'Freshteam\'s application form opens only from the posting\'s "Apply Now" button, which this tool ' +
  'never presses (it cannot tell opening a form from sending one), and then asks for a reCAPTCHA. Apply in the browser ' +
  'yourself.';

const gate = { form: 'input[name="applicant[lead_attributes[first_name]]"]', openers: freshteamSpec.start, detail: notOpen };

/** Its hooks, so tests can build it with their own timing. */
export const hooks: DriverHooks = {
  // Only the submission gate calls this, with its one-time token (R17).
  submitApplication: createSubmitter(submitButton),
};

export const freshteam = (own: DriverHooks = hooks) =>
  defineDriver(freshteamSpec, { ...own, steps: (ctx) => gatedSteps(ctx, freshteamSpec, own, gate) });

export default freshteam();
