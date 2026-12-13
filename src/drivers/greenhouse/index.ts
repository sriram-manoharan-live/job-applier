// Greenhouse hosted application form (boards.greenhouse.io, job-boards.greenhouse.io): R9-R12.
import type { Page } from 'playwright';
import { greenhouse as marker } from '../../detect/markers/greenhouse.ts';
import { normalizeQuestionKey } from '../../profile/normalize.ts';
import type { Profile } from '../../profile/schema.ts';
import { parseAtsUrl } from '../../resolve/ats-url.ts';
import type { ActionMatcher, AtsDriver, FieldStatus, PendingQuestion, RunContext, StepResult } from '../../types.ts';
import { pageFill, walkApplication } from '../../engine/walker/dom.ts';
import { goesForward } from '../../engine/walker/buttons.ts';
import { isFinalPage, type PageSnapshot } from '../../engine/walker/identify.ts';
import { fillBlock, scan, sections, type Block } from './form.ts';
import { createSubmitter } from '../submit.ts';

/** The submit button and the email-verification "send code" control are never clicked (R15). */
export const dangerousActions: readonly ActionMatcher[] = [
  { class: 'submit', selector: 'form#application-form button[type=submit]' },
  { class: 'submit', role: 'button', name: /submit application/i },
  // Any element: the resend control can be a link.
  { class: 'send-verification', name: /(send|resend|email).*(code|verification)/i },
];

/** Synthetic placeholders: the real senders are seeded per scope Q6. */
export const verificationSenders = ['no-reply@greenhouse.example', 'no-reply@us.greenhouse-mail.example'];

/** The board's API lists these as questions, but the page only has hidden inputs for them. */
const coordinateLabels = new Set(['latitude', 'longitude']);

async function fillAll(
  ctx: RunContext, step: string, blocks: Block[], pending: PendingQuestion[],
): Promise<FieldStatus[]> {
  const fillContext = { guard: ctx.guard, step };
  const fields: FieldStatus[] = [];
  for (const block of blocks) {
    const filled = await fillBlock(fillContext, block, ctx.profile as Profile);
    if ('pending' in filled) pending.push(filled.pending);
    else fields.push(filled.status);
  }
  return fields;
}

/** Expected required questions (from the board's API) that the page does not show. */
function missing(ctx: RunContext, blocks: Block[], step: string): FieldStatus[] {
  const shown = new Set(blocks.map(({ key }) => key));
  return (ctx.hints?.expectedQuestions ?? []).flatMap(({ label, required }) => {
    const key = normalizeQuestionKey(label);
    return required && !shown.has(key) && !coordinateLabels.has(key)
      ? [{ key, step, label, status: 'skipped' as const, reason: 'expected question not on the page' }] : [];
  });
}

/**
 * The self-identification block, one question at a time. An answer can reveal another question
 * (Hispanic/Latino "No" shows Race) and a block is found by its position, so the page is scanned
 * again after each answer rather than trusting positions found before it. A block is known by its
 * label (and which repeat of it it is), so neither a reveal nor a repeated label hides a question;
 * a question asked twice is answered both times.
 */
async function fillVoluntary(ctx: RunContext, pending: PendingQuestion[]): Promise<FieldStatus[]> {
  const seen = new Set<string>();
  const fields: FieldStatus[] = [];
  for (;;) {
    const blocks = await scan(ctx.frame ?? ctx.page, sections.voluntary, true);
    // The second "Gender" is "gender#1": a repeated label is a question of its own.
    const repeats = new Map<string, number>();
    const ids = blocks.map(({ key }) => {
      const repeat = repeats.get(key) ?? 0;
      repeats.set(key, repeat + 1);
      return `${key}#${repeat}`;
    });
    const index = ids.findIndex((id) => !seen.has(id));
    if (index < 0) return fields;
    const block = blocks[index]!;
    seen.add(ids[index]!);
    fields.push(...await fillAll(ctx, 'eeo', [block], pending));
  }
}

/**
 * One page of the application. The first holds the main fields (without them, markup drift would
 * fill nothing and still reach review); a later page (an extra questions page) yields only the
 * sections it has. Expected questions are checked against every page seen, on the last one.
 */
async function* fillPage(ctx: RunContext, first: boolean, last: boolean, seen: Block[]): AsyncIterable<StepResult> {
  const root = ctx.frame ?? ctx.page;
  const main = await scan(root, sections.main);
  if (first && main.length === 0) throw new Error('Greenhouse form not recognized: no application fields found');
  const questions = await scan(root, sections.questions);
  const pending: PendingQuestion[] = [];
  const contact = await fillAll(ctx, 'contact', main.filter((b) => b.control !== 'location'), pending);
  const location = await fillAll(ctx, 'location', main.filter((b) => b.control === 'location'), pending);
  if (first || contact.length > 0) yield { kind: 'filled', step: 'contact', fields: contact };
  if (first || location.length > 0) yield { kind: 'filled', step: 'location', fields: location };
  const fields = await fillAll(ctx, 'questions', questions, pending);
  const voluntary = await fillVoluntary(ctx, pending);
  seen.push(...main, ...questions, ...await scan(root, sections.allVoluntary));
  if (last) fields.push(...missing(ctx, seen, 'questions'));
  // One prompt lists every missing answer, including self-identification questions.
  if (pending.length > 0) yield { kind: 'needs-input', step: 'questions', questions: pending };
  else {
    yield { kind: 'filled', step: 'questions', fields };
    if (first || voluntary.length > 0) yield { kind: 'filled', step: 'eeo', fields: voluntary };
  }
}

/**
 * Whether the walk ends on this page: it is the final one, or it offers no way forward at all (a
 * Submit still disabled is no way forward), so the expected questions are checked here.
 */
const lastPage = (snapshot: PageSnapshot): boolean => isFinalPage(snapshot) || !snapshot.buttons.some(goesForward);

/**
 * Walks every page of the application (R47). Hosted Greenhouse keeps no draft, so a resumed run
 * refills every page; the primitives leave a field that already holds the right value alone (R23).
 * Never clicks Submit: the person reviews the form and submits it themselves.
 */
function steps(ctx: RunContext): AsyncIterable<StepResult> {
  const seen: Block[] = [];
  return walkApplication(ctx, (page, visit) => pageFill(fillPage(ctx, visit === 0, lastPage(page.snapshot), seen)),
    { label: 'Greenhouse' });
}

const driver: AtsDriver = {
  ats: 'greenhouse',
  matches: (url) => parseAtsUrl(url)?.ats === 'greenhouse',
  confirm: async (page: Page) => await page.locator(marker.selectors.join(', ')).count() > 0,
  steps,
  dangerousActions,
  verificationSenders,
  // Only the submission gate calls this, with its one-time token (R17).
  submitApplication: createSubmitter((root) => root.locator('form#application-form button[type=submit]')),
};

export default driver;
