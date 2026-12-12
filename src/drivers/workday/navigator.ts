import { normalize, settles, type FillContext } from '../../fill/primitives/core.ts';
import type { Profile } from '../../profile/index.ts';
import type { FieldStatus, RunContext, StepResult } from '../../types.ts';
import { StepMarkerMissing } from './errors.ts';
import { common, containerPrefix, locate, locateAll, type Root } from './selectors.ts';
import type { StepContext, WorkdayStep } from './steps/types.ts';

/** A validation message the page showed after Next, and the key of the field it belongs to. */
export interface ValidationError {
  key: string;
  message: string;
}

export type Advance = { kind: 'advanced' } | { kind: 'errors'; errors: ValidationError[] };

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
  throw new Error(`Workday step ${step.name} did not advance and showed no validation errors`);
}

/** The fields as the page's validation left them: each error marks its field a mismatch. */
export function withErrors(fields: readonly FieldStatus[], errors: readonly ValidationError[], step: string): FieldStatus[] {
  const reported = new Map<string, string>();
  for (const { key, message } of errors) reported.set(key, [reported.get(key), message].filter(Boolean).join('; '));
  const marked = fields.map((field): FieldStatus => reported.has(field.key)
    ? { ...field, status: 'mismatch', reason: 'validation error', label: reported.get(field.key) } : field);
  const known = new Set(fields.map((field) => field.key));
  const unknown = errors.filter((error) => !known.has(error.key)).map((error): FieldStatus =>
    ({ key: error.key, step, status: 'mismatch', reason: 'validation error', label: error.message }));
  return [...marked, ...unknown];
}

/**
 * Walks the application: find the step on the page, fill it, yield it, click Next. Errors shown
 * after Next get one repair (fill again; filling is idempotent). Errors that remain are reported
 * on the step's fields and the run stops at review, with the page left as it is for the candidate.
 */
export async function* walk(ctx: RunContext, steps: readonly WorkdayStep[], timeoutMs: number): AsyncGenerator<StepResult> {
  const root = ctx.frame ?? ctx.page;
  const profile = ctx.profile as Profile;
  const tenantHost = new URL(ctx.target.applyUrl).hostname;
  let previous: WorkdayStep | undefined;
  let previousFields: FieldStatus[] = [];
  for (;;) {
    const navigation: FillContext = { guard: ctx.guard, step: 'navigation', timeoutMs };
    const step = await currentStep(root, steps, previous, navigation);
    // Each pass moves forward, so the walk ends: a step that comes back after it advanced (Workday
    // re-rendering it once its server-side checks failed) must not be filled and clicked again.
    // With errors showing, it is reported like errors after Next, for the candidate to fix.
    if (previous && step.order <= previous.order) {
      const errors = await readErrors(root, step, false);
      if (errors.length === 0) throw new Error(`Workday returned to step ${step.name} after ${previous.name} advanced`);
      yield { kind: 'filled', step: step.name, fields: withErrors(step === previous ? previousFields : [], errors, step.name) };
      yield { kind: 'review', step: step.name };
      return;
    }
    if (step.terminal) {
      yield { kind: 'review', step: step.name };
      return;
    }
    const context: StepContext = {
      root, fill: { guard: ctx.guard, step: step.name }, profile, mode: ctx.mode,
      tenantHost, answerTimeoutMs: timeoutMs, ...(ctx.account && { account: ctx.account }),
    };
    // The page may answer Next with errors: fill again (filling is idempotent) and give it one more go.
    let fields: FieldStatus[] | undefined;
    let outcome: Advance | undefined;
    for (let attempt = 0; outcome?.kind !== 'advanced' && attempt < 2; attempt++) {
      const result = await step.fill(context);
      if ('questions' in result) {
        yield { kind: 'needs-input', step: step.name, questions: result.questions };
        return;
      }
      if ('blocked' in result) {
        yield { kind: 'blocked', ...result.blocked };
        return;
      }
      fields = result.fields;
      yield { kind: 'filled', step: step.name, fields };
      outcome = result.advanced ? { kind: 'advanced' } : await advance(root, step, navigation);
    }
    if (outcome?.kind === 'errors') {
      yield { kind: 'filled', step: step.name, fields: withErrors(fields!, outcome.errors, step.name) };
      yield { kind: 'review', step: step.name };
      return;
    }
    previous = step;
    previousFields = fields!;
  }
}
