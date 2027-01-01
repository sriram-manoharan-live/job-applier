// Zoho Recruit career sites (R54), on the driver kit (`spec.ts`): "I'm interested" opens the form on the posting, which the kit fills conservatively. No candidate account. It never submits.
import { createSubmitter } from '../submit.ts';
import { defineDriver, submitButton, type DriverHooks } from '../kit/define.ts';
import { zohorecruitSpec } from './spec.ts';

/** Its hooks, so tests can build it with their own timing. */
export const hooks: DriverHooks = {
  // Only the submission gate calls this, with its one-time token (R17).
  submitApplication: createSubmitter(submitButton),
};

export default defineDriver(zohorecruitSpec, hooks);
