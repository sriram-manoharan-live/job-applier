/** A fake ATS driver over the generic form fixture. */
import { matchQuestion } from '../../../src/fill/match/index.ts';
import { fillText } from '../../../src/fill/primitives/index.ts';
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
    // Through the fill layer, as real drivers do: the engine reads it back (SRI-124).
    const status = await fillText({ guard, step: 'contact' }, { key: 'fullName', input: page.locator('#fullName'), value: `${person.firstName} ${person.lastName}` });
    yield { kind: 'filled', step: 'contact', fields: [{ ...status, label: 'Full name' }] };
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
    await fillText({ guard, step: 'questions' }, { key: 'notice period', input: page.locator('#summary'), value: String(profile.answers[match.answerKey]) });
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

/** What the fake ATS shows after its Submit button: nothing more, or a verification-code step. */
export type SubmitBehavior = 'done' | 'verification' | 'no-code-config' | 'wrong-code' | 'rejected' | 'throws' | 'twice';

/**
 * A driver for `generic/submit.html` that fills in two fields, stops at review, and can submit only
 * through `submitApplication`, with the token the gate hands it.
 */
export function submittingDriver(behavior: SubmitBehavior): AtsDriver {
  return {
    ats: 'greenhouse',
    matches: () => true,
    confirm: async (page) => await page.locator('#application').count() === 1,
    dangerousActions: [],
    verificationSenders: ['verify@ats.example'],
    ...(behavior !== 'no-code-config' && {
      verificationEmail: {
        codePattern: /^Your verification code is: (\d{6})$/,
        linkPattern: /^Continue here: https:\/\/ats\.example\/verify\?token=[A-Za-z0-9]+$/,
      },
    }),
    steps: async function* ({ page, guard, profile }) {
      await page.locator('#fullName').fill((profile as Profile).person.firstName);
      yield { kind: 'filled', step: 'contact', fields: [{ key: 'fullName', step: 'contact', label: 'Full name', status: 'filled' }] };
      await guard(page.locator('#country'), { kind: 'selectOption', value: 'ca' });
      yield { kind: 'filled', step: 'details', fields: [{ key: 'country', step: 'details', label: 'Country', status: 'filled' }] };
      yield { kind: 'review', step: 'review' };
    },
    async submitApplication({ page, guard, authorize }) {
      if (behavior === 'throws') throw new Error('The ATS closed the page');
      const button = page.getByRole('button', { name: 'Submit', exact: true });
      if (behavior === 'rejected') {
        // No token: the guard refuses the click.
        await guard(button, { kind: 'click' });
      }
      const token = await authorize(button);
      if (behavior === 'twice') await authorize(button);
      await guard(button, { kind: 'click' }, token);
      if (behavior === 'done') return { kind: 'submitted' };
      return {
        kind: 'verification',
        enter: async (code) => {
          await page.locator('#code').fill(code);
          await guard(page.getByRole('button', { name: 'Verify', exact: true }), { kind: 'click' });
          return behavior === 'wrong-code' ? { kind: 'failed', detail: 'The code was not accepted.' } : { kind: 'submitted' };
        },
      };
    },
  };
}
