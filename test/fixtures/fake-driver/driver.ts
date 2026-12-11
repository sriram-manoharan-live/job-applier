/** A fake ATS driver over the generic form fixture. */
import { matchQuestion } from '../../../src/fill/match/index.ts';
import type { Profile } from '../../../src/profile/index.ts';
import type { AtsDriver, RunContext, StepResult } from '../../../src/types.ts';

export type FakeBehavior = 'review' | 'blocked' | 'error' | 'needs-input' | 'guard' | 'unfinished';

export const noticeOptions = ['Two weeks', 'One month'];

async function* steps(behavior: FakeBehavior, context: RunContext): AsyncIterable<StepResult> {
  const { page, guard, resume } = context;
  const profile = context.profile as Profile;
  const { person } = profile;
  // Like an ATS that keeps a draft: a resumed run skips what is already saved.
  const saved = new Set(resume?.completedSteps);
  if (!saved.has('contact')) {
    await page.locator('#fullName').fill(`${person.firstName} ${person.lastName}`);
    yield {
      kind: 'filled', step: 'contact',
      fields: [{ key: 'fullName', step: 'contact', label: 'Full name', status: 'filled' }],
    };
  }
  if (behavior === 'blocked') {
    yield { kind: 'blocked', reason: 'login-required', detail: 'Sign in to continue.' };
    return;
  }
  if (behavior === 'error') throw new Error(`Could not fill the form for ${person.firstName} ${person.lastName}`);
  if (behavior === 'needs-input' && !saved.has('questions')) {
    const match = matchQuestion('Notice period', profile);
    if (match.kind !== 'answer') {
      yield {
        kind: 'needs-input', step: 'questions',
        questions: [{ key: 'notice period', label: 'Notice period', type: 'select', options: noticeOptions, required: true }],
      };
      return;
    }
    await page.locator('#summary').fill(String(profile.answers[match.answerKey]));
    yield {
      kind: 'filled', step: 'questions',
      fields: [{ key: 'notice period', step: 'questions', label: 'Notice period', status: 'filled' }],
    };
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
