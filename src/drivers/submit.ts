import type { Frame, Locator, Page } from 'playwright';
import type { SubmitContext, SubmitResult } from '../types.ts';

type Root = Page | Frame;
type Answer = 'submitted' | 'verification' | 'error' | 'none';

export interface SubmitterOptions {
  /** How long the ATS has to answer a click. */
  timeoutMs?: number;
  pollMs?: number;
  /** How long a confirmation may still follow an alert before the alert counts as the answer. */
  alertGraceMs?: number;
}

/**
 * What the page shows after a click. These cues are deliberately generic and narrow: a code input
 * labelled as a verification or security code, a Verify button, an "application submitted/received"
 * or "thank you for applying" message, an alert with text. Anything else is no answer, which is reported
 * as such. Only visible matches count, so a hidden template or a hidden duplicate never decides.
 */
const codeInput = (root: Root) => root.getByLabel(/\b(?:verification|security) code\b/i).visible();
const verifyButton = (root: Root) => root.getByRole('button', { name: /^\s*(?:verify|confirm)(?: code)?\s*$/i }).visible();
const confirmation = (root: Root) =>
  root.getByText(/application (?:has been |was )?(?:submitted|received|sent)|thanks? (?:you )?for (?:applying|your application)/i).visible();
/** An empty live region is not an error. */
const alerts = (root: Root) => root.getByRole('alert').visible().filter({ hasText: /\S/ });
/** A confirmation already on the page before the click is not an answer to it. */
const confirmations = async (root: Root) => confirmation(root).count();

const shown = (locator: Locator) => locator.first().isVisible();

/** What a document already showed before the click; each document is measured against its own. */
type Baselines = Map<Root, { alerts: number; confirmations: number }>;
const baselines = async (roots: Root[]): Promise<Baselines> => new Map(await Promise.all(
  roots.map(async (root) => [root, { alerts: await alerts(root).count(), confirmations: await confirmations(root) }] as const),
));

/**
 * `codeStep`: a code input counts as an answer (after Submit), not while the code step itself is open.
 * `at` is where to look: an embedded application frame may detach when the host page moves on to its own
 * confirmation, and then the page is read instead.
 */
async function answer(
  at: () => Root, { timeoutMs = 30_000, pollMs = 100, alertGraceMs = 2_000 }: SubmitterOptions,
  before: Baselines, codeStep: boolean,
): Promise<Answer> {
  const deadline = Date.now() + timeoutMs;
  let alertSeen: number | undefined;
  for (;;) {
    const root = at();
    const seen = before.get(root)!;
    // A frame can go between choosing it and reading it; the next look is at the page.
    const found = await look(root, seen, codeStep).catch(() => undefined);
    if (found === 'submitted' || found === 'verification') return found;
    const now = Date.now();
    if (found === 'alert') {
      alertSeen ??= now;
      if (now - alertSeen >= alertGraceMs) return 'error';
    } else {
      alertSeen = undefined;
    }
    if (now >= deadline) return alertSeen === undefined ? 'none' : 'error';
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

/** One look at a document: what it shows now beyond what it showed before the click. */
async function look(root: Root, seen: { alerts: number; confirmations: number }, codeStep: boolean) {
  if (await confirmations(root) > seen.confirmations) return 'submitted';
  if (codeStep && await shown(codeInput(root))) return 'verification';
  return await alerts(root).count() > seen.alerts ? 'alert' : 'nothing';
}

const noAnswer = 'The application system showed nothing recognisable after Submit. Check the open window to see whether it was sent.';
const rejected = 'The application system showed an error after Submit. Check the open window.';

/**
 * A driver's `submitApplication` (R17): clicks the review page's submit control with the gate's token,
 * then reads the answer. A verification step types the code it is given and clicks Verify, or, where the
 * step has no Verify button, the submit control again (Greenhouse asks for the code above its Submit).
 */
export function createSubmitter(
  submitControl: (root: Root) => Locator, options: SubmitterOptions = {},
): (ctx: SubmitContext) => Promise<SubmitResult> {
  return async ({ page, frame, guard, authorize }) => {
    const at = (): Root => (frame && !frame.isDetached() ? frame : page);
    const root = at();
    const button = submitControl(root).visible().first();
    if (!await shown(button)) return { kind: 'failed', detail: 'The submit button is not on the page.' };
    const before = await baselines([root, page]);
    await guard(button, { kind: 'click' }, await authorize(button));
    const first = await answer(at, options, before, true);
    if (first === 'submitted') return { kind: 'submitted' };
    if (first !== 'verification') return { kind: 'failed', detail: first === 'error' ? rejected : noAnswer };
    // The code goes only into the input that asked for it, in the document that showed it. A page that moved
    // on (a frame gone, a new document) disposes the handle, and filling it fails instead of typing elsewhere.
    const input = await codeInput(at()).first().elementHandle();
    const step = at();
    return {
      kind: 'verification',
      async enter(code, authorizeVerify) {
        try {
          await input.fill(code, { timeout: 5_000 });
        } catch {
          return { kind: 'failed', detail: 'The verification step is no longer on the page, so the code was not entered.' };
        }
        const verify = await shown(verifyButton(step)) ? verifyButton(step).first() : submitControl(step).visible().first();
        if (!await shown(verify)) return { kind: 'failed', detail: 'The verification step has no Verify button.' };
        const count = await baselines([step, page]);
        await guard(verify, { kind: 'click' }, await authorizeVerify(verify));
        const next = await answer(at, options, count, false);
        return next === 'submitted'
          ? { kind: 'submitted' }
          : { kind: 'failed', detail: next === 'error' ? 'The code was not accepted.' : noAnswer };
      },
    };
  };
}

/**
 * R34: a way to notice that the candidate clicked Submit themselves. Takes the page's confirmations as they are now
 * (a confirmation already showing is not an answer) and returns a check that is true once a new one appears. A page
 * that has moved on or closed is no confirmation.
 */
export async function confirmationWatch(page: Page, frame?: Frame): Promise<() => Promise<boolean>> {
  const at = (): Root[] => [frame && !frame.isDetached() ? frame : page, page];
  // A page already closed has no confirmation to wait for.
  const seen = await baselines(at()).catch(() => undefined);
  if (!seen) return async () => false;
  return async () => {
    try {
      return (await Promise.all(at().map(async (root) => await confirmations(root) > (seen.get(root)!.confirmations)))).some(Boolean);
    } catch {
      return false;
    }
  };
}
