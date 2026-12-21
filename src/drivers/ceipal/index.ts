// CEIPAL career portals (R54), on the driver kit (`spec.ts`): the guest form ("Apply Now", apply without registration)
// is filled by id; the typed captcha and the terms box are left to the candidate. "Easy Apply" (an account) is never
// used. The guard refuses any control named "Apply Now" (R15), so a guest form that is not open yet stops the run
// (`kit/gated.ts`). It never submits.
import type { Frame, Page } from 'playwright';
import { createSubmitter } from '../submit.ts';
import { defineDriver, type DriverHooks } from '../kit/define.ts';
import { gatedSteps } from '../kit/gated.ts';
import { ceipalSpec } from './spec.ts';

/** The guest form's own Apply (an `input type=submit`), on show. */
export const applyButton = (root: Page | Frame) =>
  root.locator('#apply_without_registration #btn_apply_job_without_reg1').filter({ visible: true });

export const notOpen = 'CEIPAL\'s guest form opens only from its "Apply Now" button, which this tool never presses (it cannot ' +
  'tell opening a form from sending one). Open it in the browser and apply there yourself; do not use Easy Apply, which ' +
  'registers an account.';

const gate = { form: '#apply_without_registration #easy_firstname', openers: ceipalSpec.start, detail: notOpen };

/** Its hooks, so tests can build it with their own timing. */
export const hooks: DriverHooks = {
  // Only the submission gate calls this, with its one-time token (R17).
  submitApplication: createSubmitter(applyButton),
};

export const ceipal = (own: DriverHooks = hooks) => defineDriver(ceipalSpec, { ...own, steps: (ctx) => gatedSteps(ctx, ceipalSpec, own, gate) });

export default ceipal();
