/**
 * The conservative generic driver (R48): used only when no driver matches and the page holds an
 * application form. It fills only high-confidence fields (R11), walks pages with the shared walker
 * (R47), and stops at review, at anything ambiguous and at any account wall. It never submits: it
 * has no `submitApplication`, and every final, sign-in and sign-up control is refused by the guard.
 */
import type { Frame, Page } from 'playwright';
import { within } from '../../detect/markers/index.ts';
import { defineDriver } from '../kit/define.ts';
import { formSignals } from '../kit/page-scripts/fields.ts';
import { defineSpec } from '../kit/spec.ts';

export const genericSpec = defineSpec({
  ats: 'generic',
  name: 'This application form',
  markers: { selectors: ['form'] },
  buttons: {
    dangerous: [
      { class: 'submit', name: /\b(submit|apply|send|finish|complete)\b/i },
      { class: 'create-account', name: /\b(create|register)\b.*\baccount\b|\bregister\b/i },
      { class: 'sign-in', name: /\b(sign|log)[\s-]*in\b|\blogin\b/i },
      { class: 'send-verification', name: /\b(send|resend|request)\b.*\b(code|verification|otp)\b/i },
    ],
  },
  verificationSenders: [],
});

export type FormFrame = { kind: 'none' } | { kind: 'one'; frame: Frame } | { kind: 'many'; count: number };

/** At least this many labelled fields, one of them a way to reach the candidate, make an application form. */
const minimumFields = 2;

/**
 * The frame holding the application form: the page itself or one embedded frame. Two or more
 * frames with a form is a question the driver does not guess at. A frame that cannot be read in
 * time shows no form.
 */
export async function findApplicationFrame(page: Page, timeoutMs = 2_000): Promise<FormFrame> {
  const frames = page.frames();
  const signals = await Promise.all(frames.map((frame) => within(formSignals(frame).catch(() => undefined), timeoutMs)));
  const forms = frames.filter((_, index) => {
    const signal = signals[index];
    return !!signal && signal.contact && signal.labelled >= minimumFields;
  });
  if (forms.length === 0) return { kind: 'none' };
  if (forms.length > 1) return { kind: 'many', count: forms.length };
  return { kind: 'one', frame: forms[0]! };
}

const driver = defineDriver(genericSpec, {
  // Never chosen by URL: only when detection found no ATS (see engine/run.ts).
  matches: () => false,
  confirm: async (page) => (await findApplicationFrame(page)).kind === 'one',
});

export default driver;
