// SAP SuccessFactors Recruiting (R49), on the driver kit: its URL rules, markers, dangerous controls and account
// controls are its spec (`spec.ts`). The hosted posting's Apply opens the sign-in, where the kit's account step follows
// the Workday rule (R20); an RMK posting on the employer's own domain stops before its Apply Now, for the candidate.
// The data privacy statement is asked once per company and remembered (`consent.ts`). It never submits.
import type { Frame, Page } from 'playwright';
import type { RunContext, StepResult } from '../../types.ts';
import { defineDriver, kitSteps, type DriverHooks } from '../kit/define.ts';
import { createSubmitter } from '../submit.ts';
import { companyOf, consentPage, consentPlan, savedConsent, type Consent } from './consent.ts';
import { applyButtons, createButton, rmkApply, signInButton, successfactorsSpec } from './spec.ts';
import type { Profile } from '../../profile/schema.ts';

export { successfactorsSpec };

/**
 * An RMK posting's Apply Now is SuccessFactors' hand-off to its sign-in: page script posts the job to the employer's
 * site, then a form to the hosted site. Its words read as sending (R15), so the run never presses it; nor does it load
 * the link, which goes nowhere without that script (seen live). The candidate presses it, or gives the hosted link.
 */
export async function rmkHandOff(root: Page | Frame): Promise<StepResult | undefined> {
  if (!await root.locator(rmkApply).count()) return undefined;
  const site = new URL(root.url()).hostname;
  return {
    kind: 'blocked', reason: 'account-required',
    detail: `${site} is a SuccessFactors career site: its Apply Now leads to a candidate account sign-in, and the tool never presses ` +
      'it. Press Apply Now in the browser window and sign in there, or run this again with the hosted link ' +
      '(career…/career?company=…&career_job_req_id=…).',
  };
}

/** The final Apply on the application page (never one of the posting's), on show: what the submission gate clicks (R17). */
export const finalApply = (root: Page | Frame) => root.locator('#careerform')
  .getByRole('button', { name: /^\s*(?:apply|submit(?: application)?)\s*$/i })
  .and(root.locator(':not([id^="applyButton_"])')).filter({ visible: true });

export type SuccessfactorsTiming = Pick<DriverHooks, 'walk' | 'account'>;

/** The kit's walk, with the data privacy statement settled before each page fills; an RMK posting stops first. */
export async function* successfactorsSteps(ctx: RunContext, timing: SuccessfactorsTiming = {}): AsyncGenerator<StepResult> {
  const root = ctx.frame ?? ctx.page;
  const handOff = await rmkHandOff(root);
  if (handOff) {
    yield handOff;
    return;
  }
  let company = '';
  let consent: Consent;
  yield* kitSteps(ctx, successfactorsSpec, {
    ...timing,
    beforeFill: async (_ctx, step) => {
      company = await companyOf(root, ctx.target);
      consent = savedConsent(ctx.profile as Profile, company);
      return await consentPage(ctx, root, step, company, timing.account?.actionMs);
    },
    override: () => (field) => consentPlan(field, company, consent),
  });
}

export function createSuccessfactorsDriver(timing: SuccessfactorsTiming = {}) {
  return defineDriver(successfactorsSpec, {
    steps: (ctx) => successfactorsSteps(ctx, timing),
    // The posting's Apply and the account forms' buttons post the page's form natively to reach the next page; their
    // class still comes from the spec (sign-in, create-account), so a dry run refuses those.
    formNavigation: [...applyButtons, signInButton, createButton],
    // Only the submission gate calls this, with its one-time token (R17).
    submitApplication: createSubmitter(finalApply),
  });
}

export default createSuccessfactorsDriver();
