// iCIMS candidate portals (careers-<co>.icims.com, and the same portal framed in an employer's
// careers page): R49. Built on the driver kit (R48): its URL rules, markers, button rules, dangerous
// controls and candidate-only fields are its spec (`spec.ts`). The login is code (`account.ts`); the
// pages after it (profile, questions, EEO) are walked and filled by the kit; the e-signature page is
// the last one, and its signature is left for the candidate.
import type { RunContext, StepResult } from '../../types.ts';
import { defineDriver, kitSteps, type DriverHooks } from '../kit/define.ts';
import { createSubmitter } from '../submit.ts';
import { onLogin, signInToPortal } from './account.ts';
import { icimsSpec, pageSteps } from './spec.ts';

export { icimsSpec };

/** The final submit control on the e-signature page. */
export const submitControl = '#iCIMS_SubmitApplication';

/** Walker and account timing: the defaults for a real portal, shorter in tests. */
export interface IcimsTiming {
  walk?: DriverHooks['walk'];
  answerMs?: number;
}

/** The login first (when the portal shows it), then every page to review. */
export async function* icimsSteps(ctx: RunContext, timing: IcimsTiming = {}): AsyncGenerator<StepResult> {
  if (await onLogin(ctx.frame ?? ctx.page)) {
    const outcome = await signInToPortal(ctx, {
      ...(timing.answerMs !== undefined && { answerMs: timing.answerMs }),
      ...(timing.walk?.fillTimeoutMs !== undefined && { timeoutMs: timing.walk.fillTimeoutMs }),
    });
    if (outcome.kind === 'blocked') {
      yield { kind: 'blocked', reason: 'account-required', detail: outcome.detail };
      return;
    }
    yield { kind: 'filled', step: 'account', fields: outcome.fields };
  }
  yield* kitSteps(ctx, icimsSpec, timing.walk ? { walk: timing.walk } : {});
}

/** The driver, with its timing; the registry loads the default one. */
export function createIcimsDriver(timing: IcimsTiming = {}) {
  return defineDriver(icimsSpec, {
    steps: (ctx) => icimsSteps(ctx, timing),
    formNavigation: pageSteps,
    // Only the submission gate calls this, with its one-time token (R17).
    submitApplication: createSubmitter((root) => root.locator(submitControl)),
  });
}

export default createIcimsDriver();
