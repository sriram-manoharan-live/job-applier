import type { Frame, Locator, Page } from 'playwright';
import type { SubmitContext, SubmitResult } from '../types.ts';

type Root = Page | Frame;
type Answer = 'submitted' | 'verification' | 'error' | 'none';

export interface SubmitterOptions {
  /** How long the ATS has to answer a click. */
  timeoutMs?: number;
  pollMs?: number;
}

/**
 * What the page shows after a click. These cues are deliberately generic and narrow: a code input
 * labelled as a verification or security code, a Verify button, an "application submitted/received"
 * or "thank you for applying" message, an alert. Anything else is no answer, which is reported as such.
 */
const codeInput = (root: Root) => root.getByLabel(/^\s*(?:verification|security) code\s*$/i);
const verifyButton = (root: Root) => root.getByRole('button', { name: /^\s*(?:verify|confirm)(?: code)?\s*$/i });
const confirmation = (root: Root) => root.getByText(/application (?:submitted|received)|thank you for applying/i);
const alert = (root: Root) => root.getByRole('alert');

const visible = (locator: Locator) => locator.first().isVisible();

/** `codeStep`: a code input counts as an answer (after Submit), not while the code step itself is open. */
async function answer(
  root: Root, { timeoutMs = 30_000, pollMs = 100 }: SubmitterOptions, alertsBefore: number, codeStep: boolean,
): Promise<Answer> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await visible(confirmation(root))) return 'submitted';
    if (codeStep && await visible(codeInput(root))) return 'verification';
    if (await alert(root).count() > alertsBefore) return 'error';
    if (Date.now() >= deadline) return 'none';
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

const noAnswer = 'The application system showed nothing recognisable after Submit. Check the open window to see whether it was sent.';
const rejected = 'The application system showed an error after Submit. Check the open window.';

/**
 * A driver's `submitApplication` (R17): clicks the review page's submit control with the gate's token,
 * then reads the answer. A verification step types the code it is given and clicks Verify.
 */
export function createSubmitter(
  submitControl: (root: Root) => Locator, options: SubmitterOptions = {},
): (ctx: SubmitContext) => Promise<SubmitResult> {
  return async ({ page, frame, guard, authorize }) => {
    const root = frame ?? page;
    const button = submitControl(root).first();
    if (!await visible(button)) return { kind: 'failed', detail: 'The submit button is not on the page.' };
    const alerts = await alert(root).count();
    await guard(button, { kind: 'click' }, await authorize(button));
    const first = await answer(root, options, alerts, true);
    if (first === 'submitted') return { kind: 'submitted' };
    if (first !== 'verification') return { kind: 'failed', detail: first === 'error' ? rejected : noAnswer };
    return {
      kind: 'verification',
      async enter(code, authorizeVerify) {
        const verify = verifyButton(root).first();
        if (!await visible(verify)) return { kind: 'failed', detail: 'The verification step has no Verify button.' };
        await codeInput(root).first().fill(code);
        const before = await alert(root).count();
        await guard(verify, { kind: 'click' }, await authorizeVerify(verify));
        const next = await answer(root, options, before, false);
        return next === 'submitted'
          ? { kind: 'submitted' }
          : { kind: 'failed', detail: next === 'error' ? 'The code was not accepted.' : noAnswer };
      },
    };
  };
}
