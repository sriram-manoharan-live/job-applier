// Manatal career pages (R54), on the driver kit (`spec.ts`): its one-page form is filled conservatively and the terms
// box is left to the candidate. No candidate account. It never submits.
import type { Frame, Page } from 'playwright';
import { createSubmitter } from '../submit.ts';
import { defineDriver, type DriverHooks } from '../kit/define.ts';
import { manatalSpec } from './spec.ts';

/** Manatal's form sends with its Apply button, not a Submit. */
export const applyButton = (root: Page | Frame) => root.getByRole('button', { name: /^\s*apply\s*$/i }).filter({ visible: true });

/** Its hooks, so tests can build it with their own timing. */
export const hooks: DriverHooks = {
  // Only the submission gate calls this, with its one-time token (R17).
  submitApplication: createSubmitter(applyButton),
};

export default defineDriver(manatalSpec, hooks);
