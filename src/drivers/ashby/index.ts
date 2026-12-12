import { confirmAts, urlMatches } from '../../detect/index.ts';
import type { Locator } from 'playwright';
import type { FillContext } from '../../fill/primitives/index.ts';
import type { Profile } from '../../profile/index.ts';
import type { AtsDriver, FieldStatus, RunContext, StepResult } from '../../types.ts';
import { fillEntry } from './fields.ts';
import { fingerprintOf, pendingQuestions, scan, type Entry, type Root } from './form.ts';
import { selectors } from './selectors.ts';

export interface AshbyOptions {
  /** How long the client-rendered form may take to appear. */
  renderTimeoutMs?: number;
  /** How long "autofill from resume" may take to finish. */
  parseTimeoutMs?: number;
  /** How long the parser's busy marker may take to appear after the upload. */
  parseStartTimeoutMs?: number;
  /** Limit for each browser action and for read-back to settle. */
  fillTimeoutMs?: number;
  /** Quiet time before the form is read back for writes that landed after a field was filled. */
  settleMs?: number;
  /** How many times a field the page rewrote is filled again before it is reported a mismatch. */
  refills?: number;
}

const sameQuestions = (a: readonly Entry[], b: readonly Entry[]): boolean =>
  a.length === b.length && a.every((entry, index) => entry.label === b[index]!.label);

/** Waits for a state, and says whether it came instead of throwing when it did not. */
async function reaches(locator: Locator, state: 'attached' | 'detached', timeout: number): Promise<boolean> {
  return locator.waitFor({ state, timeout }).then(() => true, () => false);
}

export function createAshbyDriver(
  {
    renderTimeoutMs = 20_000, parseTimeoutMs = 30_000, parseStartTimeoutMs = 5_000, fillTimeoutMs,
    settleMs = 500, refills = 3,
  }: AshbyOptions = {},
): AtsDriver {
  const nodeOf = (root: Root, entry: Entry): Locator => root.locator(selectors.entry).nth(entry.index);
  /** A question's state; one the page has removed or replaced reads as changed, not as a crash. */
  const printOf = (node: Locator): Promise<string> =>
    fingerprintOf(node, fillTimeoutMs ?? 5_000).catch(() => 'gone');

  /**
   * One pass over the questions in `entries` order, filling each from the profile. Each
   * question's state is taken right after its own fill, so a write that lands later shows.
   */
  async function pass(ctx: RunContext, root: Root, entries: readonly Entry[]) {
    const fillContext: FillContext = { guard: ctx.guard, step: 'application', timeoutMs: fillTimeoutMs };
    const statuses: FieldStatus[] = [];
    const prints: string[] = [];
    for (const entry of entries) {
      const node = nodeOf(root, entry);
      statuses.push(await fillEntry(fillContext, node, entry));
      prints.push(await printOf(node));
    }
    return { statuses, prints };
  }

  /**
   * Fills every question, then reads the form back after a quiet spell and fills again only what
   * the page changed since: a parse that lands late, or one field's handler rewriting another.
   * What the page still changes after `refills` rounds is reported a mismatch, never `filled`.
   */
  async function reconcile(ctx: RunContext, root: Root, entries: readonly Entry[]): Promise<FieldStatus[]> {
    const { statuses, prints: expected } = await pass(ctx, root, entries);
    for (let round = 0; ; round++) {
      await root.waitForTimeout(settleMs);
      const now = await Promise.all(entries.map((entry) => printOf(nodeOf(root, entry))));
      const changed = entries.flatMap((_, index) => now[index] === expected[index] ? [] : [index]);
      if (changed.length === 0) return statuses;
      if (round === refills) {
        for (const index of changed) {
          statuses[index] = { ...statuses[index]!, status: 'mismatch', reason: 'the page keeps changing it' };
        }
        return statuses;
      }
      const again = await pass(ctx, root, changed.map((index) => entries[index]!));
      changed.forEach((index, at) => {
        statuses[index] = again.statuses[at]!;
        expected[index] = again.prints[at]!;
      });
    }
  }

  async function* steps(ctx: RunContext): AsyncIterable<StepResult> {
    const root: Root = ctx.frame ?? ctx.page;
    // The server sends no form: wait for the page's own script to render it.
    await root.locator(selectors.entry).first().waitFor({ state: 'visible', timeout: renderTimeoutMs });
    const entries = await scan(root, ctx.profile as Profile);

    // Ask before touching anything, so a stop leaves nothing half-filled.
    const questions = pendingQuestions(entries);
    if (questions.length > 0) {
      yield { kind: 'needs-input', step: 'application', questions };
      return;
    }

    // The resume first: its parser then overwrites fields, and only a fill after it can win (R13).
    const { statuses: uploaded } = await pass(ctx, root, entries.filter((entry) => entry.kind === 'file'));
    if (uploaded.some((field) => field.status === 'filled')) {
      // The marker may go up only once the upload request returns: wait for it to appear before
      // waiting for it to go. A parse that never starts or never ends is not fatal; whatever it
      // writes later is put back by the read-back below.
      const busy = root.locator(selectors.autofillBusy);
      if (await reaches(busy, 'attached', parseStartTimeoutMs)) await reaches(busy, 'detached', parseTimeoutMs);
    }
    yield { kind: 'filled', step: 'resume', fields: uploaded };

    // The parse may re-render the form or add questions: read it again before filling.
    const parsed = await scan(root, ctx.profile as Profile);
    const late = pendingQuestions(parsed);
    if (late.length > 0) {
      yield { kind: 'needs-input', step: 'application', questions: late };
      return;
    }
    // An answer can reveal or hide a follow-up question, shifting the ones after it: read the form
    // again after each fill and, while it keeps changing, fill the new form from the top.
    let current = parsed;
    let final: FieldStatus[];
    for (let round = 0; ; round++) {
      final = await reconcile(ctx, root, current.filter((entry) => entry.kind !== 'file'));
      const after = await scan(root, ctx.profile as Profile);
      const revealed = pendingQuestions(after);
      if (revealed.length > 0) {
        yield { kind: 'needs-input', step: 'application', questions: revealed };
        return;
      }
      if (round === refills || sameQuestions(after, current)) break;
      current = after;
    }
    for (const step of ['application', 'voluntary'] as const) {
      yield {
        kind: 'filled', step,
        fields: final.filter((field) => field.step === step),
      };
    }
    // Submit is never clicked: the guard refuses it, and review is where the person decides (R16).
    yield { kind: 'review', step: 'review' };
  }

  return {
    ats: 'ashby',
    matches: (url) => urlMatches('ashby', url),
    confirm: (page) => confirmAts(page, 'ashby'),
    steps,
    dangerousActions: [
      { class: 'submit', selector: selectors.submitButton },
      { class: 'submit', role: 'button', name: /submit application/i },
    ],
    verificationSenders: [],
  };
}

export default createAshbyDriver();
