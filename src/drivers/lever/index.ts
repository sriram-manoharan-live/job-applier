// Lever hosted application form (jobs.lever.co, jobs.eu.lever.co, embedded Lever): R49.
// Built on the driver kit (R48): URL rules, markers, field map, dangerous controls and senders are
// the spec (`spec.ts`); fields are filled conservatively by the kit and walked by the shared walker
// (R47). Lever's form is one page, so the walk is one page to review. Never clicks Submit.
import { defineDriver } from '../kit/define.ts';
import { createSubmitter } from '../submit.ts';
import { leverSpec } from './spec.ts';

export const dangerousActions = leverSpec.buttons.dangerous;
export const verificationSenders = leverSpec.verificationSenders;

export default defineDriver(leverSpec, {
  // Only the submission gate calls this, with its one-time token (R17).
  submitApplication: createSubmitter((root) => root.locator('form#application-form #btn-submit')),
});
