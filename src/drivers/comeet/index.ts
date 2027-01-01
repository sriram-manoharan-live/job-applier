// Comeet (R54), on the driver kit (`spec.ts`). Its posting page opens the application in Comeet's own frame, so its
// one hook follows it there: Apply is pressed on the posting (through the guard), and the kit walks the form in the
// frame that shows it. An application that is already the page (or its frame) is walked where it is. It never
// submits.
import type { Frame, Page } from 'playwright';
import { settles } from '../../fill/primitives/core.ts';
import type { RunContext, StepResult } from '../../types.ts';
import { createSubmitter } from '../submit.ts';
import { defineDriver, kitSteps, submitButton, type DriverHooks } from '../kit/define.ts';
import { comeetSpec } from './spec.ts';

/** The application form, by its own Angular name. */
const form = 'form#applyForm[name="applyForm"]';

const showsForm = (root: Page | Frame): Promise<boolean> => root.locator(form).first().isVisible();

/** The frame showing the application, if any does. */
async function applicationFrame(page: Page): Promise<Frame | undefined> {
  for (const frame of page.frames()) if (frame !== page.mainFrame() && await showsForm(frame)) return frame;
  return undefined;
}

type Timing = Pick<DriverHooks, 'widgets' | 'override' | 'walk' | 'account'>;

/** Opens the application from the posting and walks it in the frame that shows it. */
export async function* comeetSteps(ctx: RunContext, hooks: Timing): AsyncIterable<StepResult> {
  const root = ctx.frame ?? ctx.page;
  const walk = { ...comeetSpec, start: undefined };
  if (await showsForm(root)) {
    yield* kitSteps(ctx, walk, hooks);
    return;
  }
  const apply = root.locator(comeetSpec.start[0]!).first();
  if (await apply.isVisible()) await ctx.guard(apply, { kind: 'click' });
  let frame: Frame | undefined;
  const timeoutMs = hooks.walk?.timeoutMs ?? 15_000;
  await settles({ guard: ctx.guard, step: 'start', timeoutMs }, async () => {
    frame = await applicationFrame(ctx.page);
    return frame !== undefined || await showsForm(root);
  });
  if (!frame && !await showsForm(root)) {
    yield { kind: 'blocked', reason: 'challenge', detail: 'The Comeet application did not open. Press Apply in the browser window, then run apply resume.' };
    return;
  }
  // The run's own context learns the frame, so review, the submission gate (R17) and its screenshots look there too.
  if (frame) ctx.frame = frame;
  yield* kitSteps(ctx, walk, hooks);
}

/** Its hooks, so tests can build it with their own timing. */
export const hooks: DriverHooks = {
  // Only the submission gate calls this, with its one-time token (R17).
  submitApplication: createSubmitter(submitButton),
};

export const comeet = (own: DriverHooks = hooks) => defineDriver(comeetSpec, { ...own, steps: (ctx) => comeetSteps(ctx, own) });

export default comeet();
