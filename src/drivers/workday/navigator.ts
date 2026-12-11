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
    visible = [];
    for (const step of steps) if (await locate(root, step.marker).isVisible()) visible.push(step);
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

async function readErrors(root: Root, step: WorkdayStep): Promise<ValidationError[]> {
  const errors: ValidationError[] = [];
  for (const message of await locateAll(root, common.errorMessage).all()) {
    const container = message.locator(`xpath=ancestor::*[starts-with(@data-automation-id, "${containerPrefix}")][1]`);
    const id = await container.count() > 0
      ? (await container.getAttribute('data-automation-id') as string).slice(containerPrefix.length) : undefined;
    const key = Object.entries(step.selectors).find(([, selector]) => selector.automationId === id)?.[0];
    errors.push({ key: key ?? id ?? 'validation', message: normalize(await message.innerText()) });
  }
  return errors;
}

/**
 * Clicks Next through the guard, then waits for the page to answer: the step's marker going away,
 * or validation errors appearing. A page that does neither is stuck, which is an error.
 */
export async function advance(root: Root, step: WorkdayStep, ctx: FillContext): Promise<Advance> {
  await ctx.guard(locate(root, common.next), { kind: 'click' });
  const seen: { outcome?: Advance } = {};
  await settles(ctx, async () => {
    const errors = await readErrors(root, step);
    if (errors.length > 0) seen.outcome = { kind: 'errors', errors };
    else if (!await locate(root, step.marker).isVisible()) seen.outcome = { kind: 'advanced' };
    return seen.outcome !== undefined;
  });
  if (!seen.outcome) throw new Error(`Workday step ${step.name} did not advance and showed no validation errors`);
  return seen.outcome;
}

/** The fields as the page's validation left them: each error marks its field a mismatch. */
export function withErrors(fields: readonly FieldStatus[], errors: readonly ValidationError[], step: string): FieldStatus[] {
  const reported = new Map(errors.map((error) => [error.key, error.message]));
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
  let previous: WorkdayStep | undefined;
  for (;;) {
    const navigation: FillContext = { guard: ctx.guard, step: 'navigation', timeoutMs };
    const step = await currentStep(root, steps, previous, navigation);
    if (step.name === 'review') {
      yield { kind: 'review', step: step.name };
      return;
    }
    const context: StepContext = { root, fill: { guard: ctx.guard, step: step.name }, profile };
    let result = await step.fill(context);
    let outcome: Advance | undefined;
    for (let attempt = 0; attempt < 2 && outcome?.kind !== 'advanced'; attempt++) {
      if ('questions' in result) {
        yield { kind: 'needs-input', step: step.name, questions: result.questions };
        return;
      }
      yield { kind: 'filled', step: step.name, fields: result.fields };
      outcome = await advance(root, step, navigation);
      if (outcome.kind === 'errors' && attempt === 0) result = await step.fill(context);
    }
    if (outcome?.kind === 'errors') {
      const { fields } = result as { fields: FieldStatus[] };
      yield { kind: 'filled', step: step.name, fields: withErrors(fields, outcome.errors, step.name) };
      yield { kind: 'review', step: step.name };
      return;
    }
    previous = step;
  }
}
