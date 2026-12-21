import { defineDriver } from '../kit/define.ts';
import { createSubmitter } from '../submit.ts';
import { workableSpec } from './spec.ts';

export default defineDriver(workableSpec, {
  resumeFirst: true,
  submitApplication: createSubmitter(root => root.locator('[data-ui="apply-button"]')),
});
