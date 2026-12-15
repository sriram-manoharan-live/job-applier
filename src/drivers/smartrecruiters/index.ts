// SmartRecruiters driver (R49): the kit's conservative walk over `spec.ts`, plus what is its own: a
// first step from the posting page into the oneclick form, the optional profile import (never used:
// the form is filled from the profile), and the privacy consent, which is always the candidate's call.
import { settles } from '../../fill/primitives/core.ts';
import { answersQuestion, normalizeQuestionKey } from '../../profile/normalize.ts';
import type { Profile } from '../../profile/schema.ts';
import type { RunContext, StepResult } from '../../types.ts';
import { defineDriver, kitSteps } from '../kit/define.ts';
import type { FieldPlan } from '../kit/conservative.ts';
import type { FieldInfo } from '../kit/page-scripts/fields.ts';
import { createSubmitter } from '../submit.ts';
import { smartrecruitersSpec } from './spec.ts';

export const dangerousActions = smartrecruitersSpec.buttons.dangerous;
export const verificationSenders = smartrecruitersSpec.verificationSenders;

const form = 'oc-oneclick-form, form[data-test="oneclick-form"]';
const applyLink = 'a[href*="/oneclick-ui/"], a[data-test="apply-link"]';
const consentLabel = /\b(privacy|consent|data protection|gdpr|personal data|processing of my)\b/i;

/** The question a company's privacy consent is saved under: one answer per company, never shared between them. */
export const consentKey = (company: string): string => normalizeQuestionKey(`smartrecruiters consent ${company}`);

/**
 * The plan for the privacy consent box: ticked only when the candidate said yes for this company. No
 * answer yet asks (once; the answer is saved for the company), a no leaves it for the candidate.
 */
export function consentPlan(company: string, profile: Profile) {
  const key = consentKey(company);
  return (field: FieldInfo): FieldPlan | undefined => {
    if (field.kind !== 'checkbox' || !consentLabel.test(field.label)) return undefined;
    const saved = Object.entries(profile.answers).find(([stored]) => answersQuestion(stored, key))?.[1];
    if (saved === true || (typeof saved === 'string' && /^(yes|true)$/i.test(saved.trim()))) return { kind: 'fill', value: true };
    if (!field.required) return { kind: 'blank', reason: 'privacy consent is your call' };
    if (saved === undefined) return { kind: 'ask', question: { key, label: field.label, type: 'checkbox', required: true } };
    return { kind: 'stop', reason: 'privacy consent not given: tick it yourself' };
  };
}

/** From a posting page into the oneclick form: its apply link, nothing else on the page. */
async function* start(ctx: RunContext): AsyncGenerator<StepResult> {
  const root = ctx.frame ?? ctx.page;
  if (await root.locator(form).count() > 0) return;
  const link = root.locator(applyLink).first();
  if (await link.count() === 0) return;
  const fill = { guard: ctx.guard, step: 'start' };
  await ctx.guard(link, { kind: 'click' });
  if (!await settles(fill, async () => await root.locator(form).count() > 0)) {
    yield { kind: 'blocked', reason: 'login-required', detail: 'The apply link did not open the application. Go on in the browser window.' };
    return;
  }
  yield { kind: 'filled', step: 'start', fields: [{ key: 'start', step: 'start', status: 'skipped', reason: 'opened the application form' }] };
}

async function* steps(ctx: RunContext): AsyncGenerator<StepResult> {
  let blocked = false;
  for await (const result of start(ctx)) {
    yield result;
    blocked ||= result.kind === 'blocked';
  }
  if (blocked) return;
  yield* kitSteps(ctx, smartrecruitersSpec, { override: (run) => consentPlan(run.target.boardToken as string, run.profile as Profile) });
}

export default defineDriver(smartrecruitersSpec, {
  steps,
  // Only the submission gate calls this, with its one-time token (R17).
  submitApplication: createSubmitter((root) => root.locator('[data-test="oneclick-submit"]')),
});
