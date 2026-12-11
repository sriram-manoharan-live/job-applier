/** A fake ATS driver over the generic form fixture. */
import type { AtsDriver, RunContext, StepResult } from '../../../src/types.ts';

export type FakeBehavior = 'review' | 'blocked' | 'error' | 'needs-input' | 'guard' | 'unfinished';

async function* steps(behavior: FakeBehavior, { page, guard, profile }: RunContext): AsyncIterable<StepResult> {
  const { person } = profile as { person: { firstName: string; lastName: string } };
  await page.locator('#fullName').fill(`${person.firstName} ${person.lastName}`);
  yield {
    kind: 'filled', step: 'contact',
    fields: [{ key: 'fullName', step: 'contact', label: 'Full name', status: 'filled' }],
  };
  if (behavior === 'blocked') {
    yield { kind: 'blocked', reason: 'login-required', detail: 'Sign in to continue.' };
    return;
  }
  if (behavior === 'error') throw new Error(`Could not fill the form for ${person.firstName} ${person.lastName}`);
  if (behavior === 'needs-input') {
    yield {
      kind: 'needs-input', step: 'questions',
      questions: [{ key: 'notice period', label: 'Notice period', type: 'text', required: true }],
    };
    return;
  }
  if (behavior === 'unfinished') return;
  await guard(page.locator('#country'), { kind: 'selectOption', value: 'ca' });
  yield {
    kind: 'filled', step: 'details',
    fields: [
      { key: 'country', step: 'details', label: 'Country', status: 'filled' },
      { key: 'summary', step: 'details', status: 'skipped', reason: 'no answer' },
    ],
  };
  if (behavior === 'guard') await guard(page.getByRole('button', { name: 'Submit', exact: true }), { kind: 'click' });
  yield { kind: 'review', step: 'review' };
}

export function fakeDriver(behavior: FakeBehavior): AtsDriver {
  return {
    ats: 'greenhouse',
    matches: () => true,
    confirm: async (page) => await page.locator('#application').count() === 1,
    steps: (context) => steps(behavior, context),
    dangerousActions: [],
    verificationSenders: [],
  };
}
