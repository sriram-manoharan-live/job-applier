import { normalize, settles, type FillContext } from '../../fill/primitives/core.ts';
import type { Profile } from '../../profile/index.ts';
import type { ValidationError } from '../../engine/walker/identify.ts';
import { walkPages, withErrors, type PageAdapter, type WalkPage } from '../../engine/walker/walker.ts';
import type { RunContext, StepResult } from '../../types.ts';
import { StepMarkerMissing } from './errors.ts';
import { common, containerPrefix, locate, locateAll, type Root } from './selectors.ts';
import type { StepContext, WorkdayStep } from './steps/types.ts';

export type { ValidationError };
export { withErrors };

export type Advance = { kind: 'advanced' } | { kind: 'errors'; errors: ValidationError[] };

/** Next was clicked and the step neither left nor said why. */
export class NotAdvanced extends Error {
  constructor(step: string) {
    super(`Workday step ${step} did not advance and showed no validation errors`);
    this.name = 'NotAdvanced';
  }
}

const pathOf = (root: Root): string => {
  try {
    return new URL(root.url()).pathname;
  } catch {
    return '';
  }
};

/**
 * The step whose marker is on the page. No marker, or two, is an error naming what was expected:
 * a driver that cannot tell where it is must stop, never fill what it cannot identify (scope Q3).
 */
export async function currentStep(
  root: Root, steps: readonly WorkdayStep[], previous: WorkdayStep | undefined, ctx: FillContext,
): Promise<WorkdayStep> {
  let visible: WorkdayStep[] = [];
  await settles(ctx, async () => {
    const shown = await Promise.all(steps.map((step) => locate(root, step.marker).isVisible()));
    visible = steps.filter((_, at) => shown[at]);
    return visible.length > 0;
  });
  const [only, ...others] = visible;
  if (!only) {
    const next = previous && steps[steps.indexOf(previous) + 1];
    throw new StepMarkerMissing(
      next ? next.name : `one of ${steps.map((step) => step.name).join(', ')}`,
      `no step marker is visible at ${pathOf(root) || 'the page'}`,
    );
  }
  if (others.length > 0) {
    throw new Error(`Workday shows more than one step marker: ${visible.map((step) => step.name).join(', ')}`);
  }
  return only;
}

/** Marks the errors a page already shows, so the answer to the next click is not taken from them. */
const stale = 'data-sf-stale';

/** Runs in the page (Playwright sends its source): marks each error node as already seen. */
export function markStale(nodes: readonly { setAttribute(name: string, value: string): void }[], name: string): void {
  for (const node of nodes) node.setAttribute(name, '');
}

/** Marks the errors the page shows now: the answer to the next click is read from fresh ones only. */
export async function markErrorsSeen(root: Root): Promise<void> {
  await locateAll(root, common.errorMessage).evaluateAll(markStale, stale);
}

/** Whether the page shows an error it did not show before the last `markErrorsSeen`. */
export const freshErrorShown = async (root: Root): Promise<boolean> =>
  await root.locator(`[data-automation-id="${common.errorMessage.automationId}"]:not([${stale}]):visible`).count() > 0;

async function readErrors(root: Root, step: WorkdayStep, freshOnly: boolean): Promise<ValidationError[]> {
  const errors: ValidationError[] = [];
  const query = `[data-automation-id="${common.errorMessage.automationId}"]${freshOnly ? `:not([${stale}])` : ''}`;
  for (const message of await root.locator(query).all()) {
    // A hidden template is no complaint.
    if (!await message.isVisible()) continue;
    const container = message.locator(`xpath=ancestor::*[starts-with(@data-automation-id, "${containerPrefix}")][1]`);
    const id = await container.count() > 0
      ? (await container.getAttribute('data-automation-id') as string).slice(containerPrefix.length) : undefined;
    const key = Object.entries(step.selectors).find(([, selector]) => selector.automationId === id)?.[0];
    errors.push({ key: key ?? id ?? 'validation', message: normalize(await message.innerText()) });
  }
  return errors;
}

/**
 * Clicks the step's Next through the guard, then waits for the page to answer: the step's marker
 * going away, or validation errors appearing. Errors shown before the click are the last answer,
 * not this one: Workday keeps them up while it validates again. Only if the page settles on them,
 * with nothing new, are they the answer. A page that does neither is stuck, which is an error.
 */
export async function advance(root: Root, step: WorkdayStep, ctx: FillContext): Promise<Advance> {
  await markErrorsSeen(root);
  await ctx.guard(locate(root, step.next ?? common.next), { kind: 'click' });
  const seen: { outcome?: Advance } = {};
  await settles(ctx, async () => {
    // The marker first: errors the next page shows are that page's, not this step's.
    if (!await locate(root, step.marker).isVisible()) {
      seen.outcome = { kind: 'advanced' };
      return true;
    }
    const errors = await readErrors(root, step, true);
    if (errors.length > 0) seen.outcome = { kind: 'errors', errors };
    return seen.outcome !== undefined;
  });
  if (seen.outcome) return seen.outcome;
  const errors = await readErrors(root, step, false);
  if (errors.length > 0) return { kind: 'errors', errors };
  throw new NotAdvanced(step.name);
}

/** Workday's flow as walker pages: each step is found by its marker (R47). */
interface StepPage extends WalkPage {
  step: WorkdayStep;
}

/**
 * Walks the application with the shared walker (R47): find the step on the page, fill it, yield it,
 * click Next. Errors shown after Next get one repair (fill again; filling is idempotent); errors that
 * remain are reported on the step's fields and asked of the candidate. The account wall showing
 * after the first step means the session ended.
 */
export async function* walk(ctx: RunContext, steps: readonly WorkdayStep[], timeoutMs: number): AsyncGenerator<StepResult> {
  const root = ctx.frame ?? ctx.page;
  const profile = ctx.profile as Profile;
  const tenantHost = new URL(ctx.target.applyUrl).hostname;
  const navigation: FillContext = { guard: ctx.guard, step: 'navigation', timeoutMs };
  // The account wall right after the start page is the way in, not an ended session.
  let cameFrom: string | undefined;
  const adapter: PageAdapter<StepPage> = {
    async identify(previous) {
      cameFrom = previous?.step.name;
      const step = await currentStep(root, steps, previous?.step, navigation);
      return { key: step.name, order: step.order, terminal: !!step.terminal, step };
    },
    async fill({ step }) {
      const context: StepContext = {
        root, fill: { guard: ctx.guard, step: step.name }, profile, mode: ctx.mode,
        tenantHost, answerTimeoutMs: timeoutMs, ...(ctx.account && { account: ctx.account }),
      };
      const result = await step.fill(context);
      if ('questions' in result) return { kind: 'stop', steps: [], result: { kind: 'needs-input', step: step.name, questions: result.questions } };
      if ('blocked' in result) return { kind: 'stop', steps: [], result: { kind: 'blocked', ...result.blocked } };
      return { kind: 'filled', steps: [{ step: step.name, fields: result.fields }], advanced: result.advanced };
    },
    async advance({ step }) {
      try {
        return await advance(root, step, navigation);
      } catch (error) {
        if (error instanceof NotAdvanced) return { kind: 'stuck' };
        throw error;
      }
    },
    errors: ({ step }) => readErrors(root, step, false),
    signedOut: ({ step }) => step.order === 0 && cameFrom !== 'start',
  };
  yield* walkPages(adapter, { label: 'Workday', resume: ctx.resume, answers: profile.answers });
}
