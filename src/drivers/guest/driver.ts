import { defineDriver } from '../kit/define.ts';
import { createSubmitter } from '../submit.ts';
import type { guestSpec } from './specs.ts';

export function guestDriver(spec: ReturnType<typeof guestSpec>) {
  return defineDriver(spec, {
    submitApplication: createSubmitter((root) => root.locator(spec.submitSelector)),
  });
}
