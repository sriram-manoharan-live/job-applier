import { settles } from '../../fill/primitives/core.ts';
import { defineDriver, kitSteps } from '../kit/define.ts';
import { createSubmitter } from '../submit.ts';
import { bamboohr } from '../guest/specs.ts';

export default defineDriver(bamboohr, {
  submitApplication: createSubmitter((root) => root.locator(bamboohr.submitSelector)),
  async *steps(ctx) {
    const root = ctx.frame ?? ctx.page;
    const [form, opener] = bamboohr.markers.selectors;
    const start = root.locator(opener!);
    if (await start.isVisible()) {
      await ctx.guard(start, { kind: 'click' });
      if (!await settles({ guard: ctx.guard, step: 'start' }, () => root.locator(form!).isVisible())) {
        yield { kind: 'blocked', reason: 'login-required', detail: 'The application form did not open.' };
        return;
      }
    }
    yield* kitSteps(ctx, bamboohr);
  },
});
