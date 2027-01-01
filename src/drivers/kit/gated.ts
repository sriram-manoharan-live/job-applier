/**
 * A portal whose application form opens only from a button the guard refuses by its name (R54: Freshteam's and
 * CEIPAL's "Apply Now" — the guard cannot tell opening a form from sending one, R15). Its openers are tried through
 * the guard; when the form is still closed the run stops and says why, and when it is open the kit walks it.
 */
import { GuardStop } from '../../browser/guard.ts';
import { settles } from '../../fill/primitives/core.ts';
import type { RunContext, StepResult } from '../../types.ts';
import { kitSteps, type DriverHooks } from './define.ts';
import type { AtsSpec } from './spec.ts';

export interface Gate {
  /** A control of the application form: it shows once the form is open. */
  form: string;
  /** What opens it, tried in order through the guard. */
  openers: readonly string[];
  /** Why the run stopped, for the candidate. */
  detail: string;
}

type Timing = Pick<DriverHooks, 'widgets' | 'override' | 'walk' | 'account'>;

export async function* gatedSteps(ctx: RunContext, spec: AtsSpec, hooks: Timing, gate: Gate): AsyncIterable<StepResult> {
  const root = ctx.frame ?? ctx.page;
  const form = root.locator(gate.form).first();
  if (!await form.isVisible()) {
    for (const selector of gate.openers) {
      const opener = root.locator(selector).first();
      if (!await opener.isVisible()) continue;
      try {
        await ctx.guard(opener, { kind: 'click' });
      } catch (error) {
        if (!(error instanceof GuardStop)) throw error;
      }
      break;
    }
    if (!await settles({ guard: ctx.guard, step: 'start', timeoutMs: hooks.walk?.timeoutMs ?? 10_000 }, () => form.isVisible())) {
      yield { kind: 'blocked', reason: 'challenge', detail: gate.detail };
      return;
    }
  }
  yield* kitSteps(ctx, { ...spec, start: undefined }, hooks);
}
