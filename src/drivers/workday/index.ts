import { workday } from '../../detect/markers/workday.ts';
import { parseAtsUrl } from '../../resolve/ats-url.ts';
import type { ActionMatcher, AtsDriver, RunContext, StepResult } from '../../types.ts';
import { walk } from './navigator.ts';
import { common } from './selectors.ts';
import { loadSteps } from './steps/index.ts';
import { createSubmitter } from '../submit.ts';

export interface WorkdayDriverOptions {
  /** Where the step files are; tests point it at their own. */
  stepsDirectory?: string;
  /** How long to wait for a page to show its step or answer Next. */
  timeoutMs?: number;
}

// Sign-in and account creation are for a live run with the saved or confirmed account (R20).
// The last page's button reads "Submit": only the candidate may use it (R15).
export const dangerousActions: readonly ActionMatcher[] = [
  { class: 'submit', selector: `[data-automation-id="${common.next.automationId}"]`, name: /\bsubmit\b/i },
  { class: 'create-account', selector: '[data-automation-id="createAccountSubmitButton"]' },
  { class: 'sign-in', selector: '[data-automation-id="signInSubmitButton"]' },
  // Confirming the account's email code finishes creating the account.
  { class: 'create-account', selector: '[data-automation-id="verifyCodeButton"]' },
  // The step falls back to the button's name when a tenant lacks the id; so does the guard.
  { class: 'sign-in', role: 'button', name: /^\s*(?:sign|log)[\s-]*in\s*$/i },
];

export function createWorkdayDriver({ stepsDirectory, timeoutMs = 15_000 }: WorkdayDriverOptions = {}): AtsDriver {
  async function* steps(context: RunContext): AsyncIterable<StepResult> {
    yield* walk(context, await loadSteps(stepsDirectory), timeoutMs);
  }
  return {
    ats: 'workday',
    matches: (url) => parseAtsUrl(url)?.ats === 'workday',
    confirm: async (page) => await page.locator(workday.selectors.join(', ')).count() > 0,
    steps,
    dangerousActions,
    verificationSenders: [],
    // The review page's footer button reads "Submit". Only the submission gate calls this (R17).
    submitApplication: createSubmitter((root) => root.locator(`[data-automation-id="${common.next.automationId}"]`, { hasText: /\bsubmit\b/i })),
  };
}

export default createWorkdayDriver();
