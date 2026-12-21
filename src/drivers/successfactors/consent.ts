/**
 * SuccessFactors' data privacy statement (R49): the candidate's call, asked once per company and then remembered.
 *
 * A company's statement shows as a dialog to Accept or Decline before its application, or as a box on the form. The
 * first time, the run stops and asks the candidate (a never-draft question: the model never answers it). The answer
 * is saved like any other, under a key that names the company, so the next application to that company accepts
 * (or stops at) the statement by itself, and another company asks again. A "no" is never acted on: the run stops at
 * review and the statement stays for the candidate.
 */
import type { Frame, Page } from 'playwright';
import type { PageFill } from '../../engine/walker/walker.ts';
import { settles, type FillContext } from '../../fill/primitives/core.ts';
import { answersQuestion, normalizeQuestionKey } from '../../profile/normalize.ts';
import type { Profile } from '../../profile/schema.ts';
import type { AtsTarget, FieldStatus, PendingQuestion, RunContext } from '../../types.ts';
import type { FieldPlan } from '../kit/conservative.ts';
import type { FieldInfo } from '../kit/page-scripts/fields.ts';

/** The statement's dialog, and its own buttons. */
export const consentDialog = '[role="dialog"]:has-text("privacy")';
const acceptButton = 'button:text-is("Accept")';

/** A box on the form that agrees to the statement. */
export const consentLabel = /\b(?:data privacy|privacy statement|privacy policy|privacy notice|data protection)\b/i;

export type Consent = 'yes' | 'no' | undefined;

const companyId = /^[A-Za-z0-9_-]{1,60}$/;

/**
 * The company a SuccessFactors page belongs to: the id its own form carries (every hosted page has it, whatever its
 * URL), else its URL's, else the target's tenant, else the site's host. The same employer reached from its RMK site
 * and from a hosted link is one company.
 */
export async function companyOf(root: Page | Frame, target: Pick<AtsTarget, 'tenant' | 'applyUrl'>): Promise<string> {
  const field = root.locator('#careerform #career_company').first();
  const params = URL.parse(root.url())?.searchParams;
  const named = [await field.count() ? await field.getAttribute('value') : null, params?.get('company'), params?.get('career_company')];
  return named.find((value) => !!value && companyId.test(value)) ?? target.tenant ?? new URL(target.applyUrl).hostname;
}

/** Where the candidate's answer is kept: one key per company. */
export const consentKey = (company: string): string => normalizeQuestionKey(`data privacy consent ${company}`);

export const consentQuestion = (company: string): PendingQuestion => ({
  key: consentKey(company),
  label: `Do you accept the data privacy statement of ${company}'s career site? Asked once for this company.`,
  type: 'radio', options: ['Yes', 'No'], required: true,
});

const yes = /^(?:yes|y|true|accept|accepted|i accept|agree|i agree)$/;
const no = /^(?:no|n|false|decline|declined|i decline)$/;

/** The candidate's saved answer for this company, if they gave one. */
export function savedConsent(profile: Profile, company: string): Consent {
  const key = consentKey(company);
  const stored = Object.entries(profile.answers).find(([name]) => answersQuestion(name, key))?.[1];
  if (typeof stored === 'boolean') return stored ? 'yes' : 'no';
  if (typeof stored !== 'string') return undefined;
  const answer = normalizeQuestionKey(stored);
  return yes.test(answer) ? 'yes' : no.test(answer) ? 'no' : undefined;
}

const declined = (company: string): string =>
  `You declined ${company}'s data privacy statement: settle it in the browser window, or change your saved answer.`;

/** The plan for a statement box on the form; undefined for any other field. */
export function consentPlan(field: FieldInfo, company: string, consent: Consent): FieldPlan | undefined {
  if (field.kind !== 'checkbox' || !consentLabel.test(field.label)) return undefined;
  if (consent === 'yes') return { kind: 'fill', value: true };
  if (consent === 'no') return { kind: 'stop', reason: declined(company) };
  return { kind: 'ask', question: consentQuestion(company) };
}

/**
 * The statement's dialog on `root`, if it shows: accepted on the candidate's saved yes, else the page stops (asked,
 * or at review after a no). Undefined: nothing showed, or it was accepted and the page fills as usual.
 */
export async function consentPage(ctx: RunContext, root: Page | Frame, step: string, company: string, timeoutMs = 5_000): Promise<PageFill | undefined> {
  const dialog = root.locator(consentDialog).filter({ visible: true }).first();
  if (!await dialog.isVisible()) return undefined;
  const consent = savedConsent(ctx.profile as Profile, company);
  const left = (reason: string): FieldStatus => ({ key: consentKey(company), step, label: 'Data privacy statement', status: 'mismatch', reason });
  if (consent === undefined) return { kind: 'stop', steps: [], result: { kind: 'needs-input', step, questions: [consentQuestion(company)] } };
  if (consent === 'no') return { kind: 'stop', steps: [{ step, fields: [left(declined(company))] }], result: { kind: 'review', step } };
  const fill: FillContext = { guard: ctx.guard, step, timeoutMs };
  await ctx.guard(dialog.locator(acceptButton).first(), { kind: 'click' });
  if (await settles(fill, async () => !await dialog.isVisible())) return undefined;
  return { kind: 'stop', steps: [{ step, fields: [left('the statement did not close: accept it in the browser window')] }], result: { kind: 'review', step } };
}
